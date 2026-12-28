#include <napi.h>

#include "rois/core/version.hpp"
#include "rois/runtime/environment.hpp"

namespace
{
Napi::Value version(const Napi::CallbackInfo & info)
{
  return Napi::String::New(info.Env(), rois::core::VERSION);
}

Napi::Value rmw_implementation(const Napi::CallbackInfo & info)
{
  return Napi::String::New(info.Env(), rois::runtime::rmw_implementation());
}

Napi::Object init(Napi::Env env, Napi::Object exports)
{
  exports.Set("version", Napi::Function::New(env, version, "version"));
  exports.Set(
    "rmwImplementation", Napi::Function::New(env, rmw_implementation, "rmwImplementation"));
  return exports;
}
}  // namespace

NODE_API_MODULE(rois, init)
