// Node 26 / Linux. The launcher supplies the process-wide platform. Each
// native thread owns a separate V8 isolate, Node environment and libuv loop.
#include <node.h>
#include <poll.h>
#include <unistd.h>
#include <chrono>
#include <condition_variable>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

namespace {
using Args = const v8::FunctionCallbackInfo<v8::Value>&;

struct Slot {
  std::mutex mutex;
  std::condition_variable changed;
  std::thread thread;
  node::Environment* env = nullptr;
  bool stop = false, waiting = false, pending = false, ready = false, dead = false;
  std::string input, output;

  void request_stop() {
    std::lock_guard lock(mutex);
    if (stop) return;
    stop = true;
    // Let idle isolates stop themselves. Only interrupt a running test from
    // the host, while the lock prevents the environment from being freed.
    if (env && !waiting) node::Stop(env);
    changed.notify_one();
  }

  // Called on the child isolate. Block only between completed test trees.
  static void next(Args args) {
    auto* self = static_cast<Slot*>(args.Data().As<v8::External>()->Value());
    auto* isolate = args.GetIsolate();
    std::unique_lock lock(self->mutex);
    if (args.Length() == 1 && args[0]->IsString()) {
      v8::String::Utf8Value text(isolate, args[0]);
      if (*text != nullptr) {
        self->output.assign(*text, text.length());
        self->ready = true;
        self->changed.notify_one();
      }
    }
    self->waiting = true;
    self->changed.wait(lock, [&] { return self->pending || self->stop; });
    self->waiting = false;
    if (self->stop) {
      node::Stop(self->env);
      return;
    }
    self->pending = false;
    v8::Local<v8::String> next_input;
    if (!v8::String::NewFromUtf8(isolate, self->input.data(), v8::NewStringType::kNormal,
                                 static_cast<int>(self->input.size()))
             .ToLocal(&next_input)) {
      return;
    }
    args.GetReturnValue().Set(next_input);
  }

  void run(node::MultiIsolatePlatform* platform, const std::string& entry) {
    std::vector<std::string> errors;
    auto flags = static_cast<node::EnvironmentFlags::Flags>(
        node::EnvironmentFlags::kNoCreateInspector | node::EnvironmentFlags::kTrackUnmanagedFds |
        node::EnvironmentFlags::kNoNativeAddons);
    auto setup = node::CommonEnvironmentSetup::Create(
        platform, &errors, std::vector<std::string>{"node", entry}, std::vector<std::string>{},
        flags, node::AllocateEnvironmentThreadId());
    if (!setup) {
      for (auto& e : errors) fprintf(stderr, "%s\n", e.c_str());
      return;
    }
    auto* iso = setup->isolate();
    v8::Locker locker(iso);
    v8::Isolate::Scope scope(iso);
    v8::HandleScope handles(iso);
    auto context = setup->context();
    v8::Context::Scope entered(context);
    auto* active_env = setup->env();
    {
      std::lock_guard lock(mutex);
      env = active_env;
      if (stop) node::Stop(active_env);
    }
    node::SetProcessExitHandler(active_env, [](node::Environment* e, int) { node::Stop(e); });
    v8::Local<v8::Function> fn;
    if (v8::Function::New(context, next, v8::External::New(iso, this)).ToLocal(&fn)) {
      if (context->Global()
              ->Set(context, v8::String::NewFromUtf8Literal(iso, "clotNext"), fn)
              .FromMaybe(false)) {
        auto loaded = node::LoadEnvironment(
            active_env,
            "process.env = {...process.env};"
            "require('node:module').createRequire(process.argv[1])(process.argv[1]);");
        if (!loaded.IsEmpty()) (void)node::SpinEventLoop(active_env).FromMaybe(1);
      }
    }
    {
      std::lock_guard lock(mutex);
      env = nullptr;
    }
    node::Stop(active_env);
  }

  ~Slot() {
    request_stop();
    if (thread.joinable()) thread.join();
  }
};

struct Pool {
  std::vector<std::unique_ptr<Slot>> slots;

  void stop_all() {
    for (auto& slot : slots) {
      if (slot) slot->request_stop();
    }
  }

  static void round(Args args) {
    auto* self = static_cast<Pool*>(args.Data().As<v8::External>()->Value());
    auto* iso = args.GetIsolate();
    auto ctx = iso->GetCurrentContext();
    if (args.Length() != 2 || !args[0]->IsString() || !args[1]->IsArray()) {
      iso->ThrowError("expected bootstrap path and jobs");
      return;
    }
    v8::String::Utf8Value path(iso, args[0]);
    if (*path == nullptr) {
      iso->ThrowError("invalid bootstrap path");
      return;
    }
    auto jobs = args[1].As<v8::Array>();
    auto size = jobs->Length();
    if (size > 32 || (!self->slots.empty() && self->slots.size() != size)) {
      iso->ThrowError("invalid embedded pool size");
      return;
    }
    auto* platform = node::GetMultiIsolatePlatform(node::GetCurrentEnvironment(ctx));
    std::vector<std::string> encoded;
    encoded.reserve(size);
    for (uint32_t i = 0; i < size; ++i) {
      v8::Local<v8::Value> value;
      if (!jobs->Get(ctx, i).ToLocal(&value) || !value->IsString()) {
        iso->ThrowError("invalid job");
        return;
      }
      v8::String::Utf8Value input(iso, value);
      if (*input == nullptr) {
        iso->ThrowError("invalid job string");
        return;
      }
      encoded.emplace_back(*input, input.length());
    }
    for (uint32_t i = 0; i < size; ++i) {
      if (i == self->slots.size()) {
        self->slots.push_back(std::make_unique<Slot>());
        auto* slot = self->slots.back().get();
        slot->thread = std::thread([slot, platform, entry = std::string(*path)] {
          slot->run(platform, entry);
          std::lock_guard lock(slot->mutex);
          slot->dead = true;
          slot->changed.notify_one();
        });
      }
      auto& slot = *self->slots[i];
      std::lock_guard lock(slot.mutex);
      slot.input = std::move(encoded[i]);
      slot.pending = true;
      slot.changed.notify_one();
    }
    auto results = v8::Array::New(iso, size);
    for (uint32_t i = 0; i < size; ++i) {
      auto& slot = *self->slots[i];
      std::unique_lock lock(slot.mutex);
      while (!slot.ready && !slot.dead) {
        if (!slot.changed.wait_for(lock, std::chrono::milliseconds(25),
                                   [&] { return slot.ready || slot.dead; })) {
          struct pollfd pfd{STDIN_FILENO, POLLHUP | POLLERR, 0};
          if (poll(&pfd, 1, 0) > 0 && (pfd.revents & (POLLHUP | POLLERR | POLLNVAL))) {
            lock.unlock();
            self->stop_all();
            _exit(0);
          }
        }
      }
      if (slot.dead) {
        lock.unlock();
        self->stop_all();
        iso->ThrowError("embedded environment exited early");
        return;
      }
      v8::Local<v8::String> out_str;
      if (!v8::String::NewFromUtf8(iso, slot.output.data(), v8::NewStringType::kNormal,
                                   static_cast<int>(slot.output.size()))
               .ToLocal(&out_str)) {
        lock.unlock();
        self->stop_all();
        iso->ThrowError("oversized embedded result");
        return;
      }
      results->Set(ctx, i, out_str).Check();
      slot.ready = false;
    }
    args.GetReturnValue().Set(results);
  }
};
}  // namespace

NODE_MODULE_INIT() {
  auto* iso = v8::Isolate::GetCurrent();
  auto* pool = new Pool();
  node::AddEnvironmentCleanupHook(iso, [](void* p) { delete static_cast<Pool*>(p); }, pool);
  auto fn = v8::Function::New(context, Pool::round, v8::External::New(iso, pool)).ToLocalChecked();
  exports->Set(context, v8::String::NewFromUtf8Literal(iso, "round"), fn).Check();
}
