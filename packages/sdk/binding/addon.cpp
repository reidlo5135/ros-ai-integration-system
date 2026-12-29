#include <napi.h>

#include "convert.hpp"
#include "rais/core/version.hpp"
#include "rais/runtime/environment.hpp"
#include "runtime_wrap.hpp"

namespace
{
Napi::Value version(const Napi::CallbackInfo & info)
{
  return Napi::String::New(info.Env(), rais::core::VERSION);
}

Napi::Value rmw_implementation(const Napi::CallbackInfo & info)
{
  return rais::binding::with_error_code(
    info.Env(), [&] { return Napi::String::New(info.Env(), rais::runtime::rmw_implementation()); });
}

Napi::Object init(Napi::Env env, Napi::Object exports)
{
  exports.Set("version", Napi::Function::New(env, version, "version"));
  exports.Set(
    "rmwImplementation", Napi::Function::New(env, rmw_implementation, "rmwImplementation"));
  exports.Set("Runtime", rais::binding::RuntimeWrap::define(env));
  return exports;
}
}  // namespace

NODE_API_MODULE(rais, init)
