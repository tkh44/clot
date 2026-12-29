// Node 26 / Linux. The launcher supplies the process-wide platform. Each
// native thread owns a separate V8 isolate, Node environment and libuv loop.
#include <node.h>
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
  bool stop = false, pending = false, ready = false, dead = false;
  std::string input, output;

  // Called on the child isolate. Block only between completed test trees.
  static void next(Args args) {
    auto* self = static_cast<Slot*>(args.Data().As<v8::External>()->Value());
    auto* isolate = args.GetIsolate();
    std::unique_lock lock(self->mutex);
    if (args.Length() == 1 && args[0]->IsString()) {
      v8::String::Utf8Value text(isolate, args[0]);
      self->output.assign(*text, text.length());
      self->ready = true;
      self->changed.notify_one();
    }
    self->changed.wait(lock, [&] { return self->pending || self->stop; });
    if (self->stop) return;
    self->pending = false;
    args.GetReturnValue().Set(
        v8::String::NewFromUtf8(isolate, self->input.c_str()).ToLocalChecked());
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
    auto* env = setup->env();
    node::SetProcessExitHandler(env, [](node::Environment* e, int) { node::Stop(e); });
    auto fn = v8::Function::New(context, next, v8::External::New(iso, this)).ToLocalChecked();
    context->Global()->Set(context, v8::String::NewFromUtf8Literal(iso, "clotNext"), fn).Check();
    auto loaded = node::LoadEnvironment(
        env,
        "process.env = {...process.env};"
        "require('node:module').createRequire(process.argv[1])(process.argv[1]);");
    if (!loaded.IsEmpty()) (void)node::SpinEventLoop(env).FromMaybe(1);
    node::Stop(env);
  }

  ~Slot() {
    {
      std::lock_guard lock(mutex);
      stop = true;
      changed.notify_one();
    }
    if (thread.joinable()) thread.join();
  }
};

struct Pool {
  std::vector<std::unique_ptr<Slot>> slots;

  static void round(Args args) {
    auto* self = static_cast<Pool*>(args.Data().As<v8::External>()->Value());
    auto* iso = args.GetIsolate();
    auto ctx = iso->GetCurrentContext();
    if (args.Length() != 2 || !args[0]->IsString() || !args[1]->IsArray()) {
      iso->ThrowError("expected bootstrap path and jobs");
      return;
    }
    v8::String::Utf8Value path(iso, args[0]);
    auto jobs = args[1].As<v8::Array>();
    auto size = jobs->Length();
    if (size > 32 || (!self->slots.empty() && self->slots.size() != size)) {
      iso->ThrowError("invalid embedded pool size");
      return;
    }
    auto* platform = node::GetMultiIsolatePlatform(node::GetCurrentEnvironment(ctx));
    for (uint32_t i = 0; i < size; ++i) {
      auto value = jobs->Get(ctx, i).ToLocalChecked();
      if (!value->IsString()) {
        iso->ThrowError("invalid job");
        return;
      }
      v8::String::Utf8Value input(iso, value);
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
      slot.input.assign(*input, input.length());
      slot.pending = true;
      slot.changed.notify_one();
    }
    auto results = v8::Array::New(iso, size);
    for (uint32_t i = 0; i < size; ++i) {
      auto& slot = *self->slots[i];
      std::unique_lock lock(slot.mutex);
      slot.changed.wait(lock, [&] { return slot.ready || slot.dead; });
      if (slot.dead) {
        iso->ThrowError("embedded environment exited early");
        return;
      }
      results->Set(ctx, i, v8::String::NewFromUtf8(iso, slot.output.c_str()).ToLocalChecked())
          .Check();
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
