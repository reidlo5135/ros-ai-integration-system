#ifndef CONVERT_HPP_
#define CONVERT_HPP_

#include <napi.h>

#include <cstdint>
#include <stdexcept>
#include <string>
#include <utility>

#include "rais/core/bounded_queue.hpp"
#include "rais/core/diagnostics.hpp"
#include "rais/core/types.hpp"

// Conversions between C++ and JavaScript values. All of them run on the JS thread.
namespace rais::binding
{
// An Error with a "code" property, such as "INVALID_ARGUMENT".
Napi::Error to_js_error(Napi::Env env, core::ErrorCode code, const std::string & message);

// Runs a function that JavaScript called. C++ exceptions leave it as an Error with a code.
template <typename Function>
auto with_error_code(Napi::Env env, Function && function) -> decltype(function())
{
  try {
    return std::forward<Function>(function)();
  } catch (const Napi::Error &) {
    throw;  // already a JavaScript error
  } catch (const core::Error & e) {
    throw to_js_error(env, e.code(), e.what());
  } catch (const std::invalid_argument & e) {
    // rclcpp reports an invalid topic or node name this way.
    throw to_js_error(env, core::ErrorCode::INVALID_ARGUMENT, e.what());
  } catch (const std::exception & e) {
    throw to_js_error(env, core::ErrorCode::INTERNAL_ERROR, e.what());
  }
}

// The functions below throw core::Error with INVALID_ARGUMENT. "name" goes into the message.
Napi::Object to_object(const Napi::Value & value, const std::string & name);
Napi::Function to_function(const Napi::Value & value, const std::string & name);
std::int64_t to_integer(
  const Napi::Value & value, const std::string & name, std::int64_t min, std::int64_t max);
core::SubscriptionSpec to_subscription_spec(const Napi::Value & value);

Napi::Object to_js(Napi::Env env, const core::OdometrySample & sample);
Napi::Object to_js(Napi::Env env, const core::TopicInfo & topic);
Napi::Object to_js(
  Napi::Env env, const core::Diagnostics & diagnostics, const core::QueueStats & queue);
}  // namespace rais::binding

#endif  // CONVERT_HPP_
