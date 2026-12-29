#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")"
headers="${NODE_INCLUDE:-$(node -p 'require("node:path").resolve(process.execPath, "../../include/node")')}"
test -f "$headers/node.h" || { echo 'Set NODE_INCLUDE to the headers matching node on PATH' >&2; exit 1; }
"${CXX:-c++}" -std=c++20 -fPIC -shared -pthread -O3 -fvisibility=hidden -I"$headers" embed.cc -o embed.node
