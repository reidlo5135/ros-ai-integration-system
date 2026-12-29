#include "convert.hpp"

#include <cmath>
#include <initializer_list>
#include <limits>

namespace rais::binding
{
namespace
{
[[noreturn]] void reject(const std::string & message)
{
  throw core::Error(core::ErrorCode::INVALID_ARGUMENT, message);
}

// undefined selects the first choice.
template <typename Enum>
Enum to_choice(
  const Napi::Value & value, const std::string & name,
  std::initializer_list<std::pair<const char *, Enum>> choices)
{
  if (value.IsUndefined()) {
    return choices.begin()->second;
  }
  const std::string text = value.IsString() ? value.As<Napi::String>().Utf8Value() : "";
  std::string expected;
  for (const auto & [choice, result] : choices) {
    if (text == choice) {
      return result;
    }
    expected += expected.empty() ? "" : ", ";
    expected += choice;
  }
  reject(name + " must be one of: " + expected);
}

const char * to_string(core::RuntimeState state)
{
  switch (state) {
    case core::RuntimeState::RUNNING:
      return "RUNNING";
    case core::RuntimeState::STOPPED:
      return "STOPPED";
    case core::RuntimeState::FAILED:
      break;
  }
  return "FAILED";
}

const char * to_string(core::SourceClock clock)
{
  switch (clock) {
    case core::SourceClock::ROS:
      return "ros";
    case core::SourceClock::SYSTEM:
      return "system";
    case core::SourceClock::UNKNOWN:
      break;
  }
  return "unknown";
}

Napi::Object to_js(Napi::Env env, const core::Vector3 & vector)
{
  auto object = Napi::Object::New(env);
  object.Set("x", vector.x);
  object.Set("y", vector.y);
  object.Set("z", vector.z);
  return object;
}

Napi::Object to_js(Napi::Env env, const core::Quaternion & quaternion)
{
  auto object = to_js(env, core::Vector3{quaternion.x, quaternion.y, quaternion.z});
  object.Set("w", quaternion.w);
  return object;
}

// Counters stay far below 2^53, where a double stops being exact.
Napi::Number to_number(Napi::Env env, std::uint64_t value)
{
  return Napi::Number::New(env, static_cast<double>(value));
}
}  // namespace

Napi::Error to_js_error(Napi::Env env, core::ErrorCode code, const std::string & message)
{
  auto error = Napi::Error::New(env, message);
  error.Set("code", Napi::String::New(env, core::to_string(code)));
  return error;
}

Napi::Object to_object(const Napi::Value & value, const std::string & name)
{
  if (!value.IsObject()) {
    reject(name + " must be an object");
  }
  return value.As<Napi::Object>();
}

Napi::Function to_function(const Napi::Value & value, const std::string & name)
{
  if (!value.IsFunction()) {
    reject(name + " must be a function");
  }
  return value.As<Napi::Function>();
}

std::int64_t to_integer(
  const Napi::Value & value, const std::string & name, std::int64_t min, std::int64_t max)
{
  const double number =
    value.IsNumber() ? value.As<Napi::Number>().DoubleValue() : std::nan("not a number");
  // NaN fails every comparison, so it is rejected here too.
  if (
    !(number >= static_cast<double>(min) && number <= static_cast<double>(max)) ||
    std::trunc(number) != number) {
    reject(name + " must be an integer from " + std::to_string(min) + " to " + std::to_string(max));
  }
  return static_cast<std::int64_t>(number);
}

core::SubscriptionSpec to_subscription_spec(const Napi::Value & value)
{
  const auto object = to_object(value, "spec");
  core::SubscriptionSpec spec;

  const Napi::Value topic = object.Get("topic");
  if (!topic.IsString()) {
    reject("spec.topic must be a string");
  }
  spec.topic = topic.As<Napi::String>().Utf8Value();

  const auto qos = to_object(object.Get("qos"), "spec.qos");
  spec.qos.reliability = to_choice<core::Reliability>(
    qos.Get("reliability"), "spec.qos.reliability",
    {{"reliable", core::Reliability::RELIABLE}, {"best_effort", core::Reliability::BEST_EFFORT}});
  spec.qos.durability = to_choice<core::Durability>(
    qos.Get("durability"), "spec.qos.durability",
    {{"volatile", core::Durability::VOLATILE},
     {"transient_local", core::Durability::TRANSIENT_LOCAL}});
  const Napi::Value depth = qos.Get("depth");
  if (!depth.IsUndefined()) {
    spec.qos.depth = static_cast<std::size_t>(
      to_integer(depth, "spec.qos.depth", 1, std::numeric_limits<std::int32_t>::max()));
  }

  spec.source_clock = to_choice<core::SourceClock>(
    object.Get("sourceClock"), "spec.sourceClock",
    {{"unknown", core::SourceClock::UNKNOWN},
     {"ros", core::SourceClock::ROS},
     {"system", core::SourceClock::SYSTEM}});
  return spec;
}

Napi::Object to_js(Napi::Env env, const core::OdometrySample & sample)
{
  auto object = Napi::Object::New(env);
  object.Set("subscriptionId", sample.subscription_id);
  object.Set("sequence", to_number(env, sample.sequence));
  if (sample.source_time) {
    auto time = Napi::Object::New(env);
    time.Set("sec", sample.source_time->sec);
    time.Set("nanosec", sample.source_time->nanosec);
    object.Set("sourceTime", time);
  } else {
    object.Set("sourceTime", env.Null());
  }
  object.Set("sourceClock", to_string(sample.source_clock));
  object.Set("receivedUnixNs", Napi::BigInt::New(env, sample.received_unix_ns));
  object.Set("receivedMonoNs", Napi::BigInt::New(env, sample.received_mono_ns));
  object.Set("frameId", sample.frame_id);
  object.Set("childFrameId", sample.child_frame_id);
  object.Set("position", to_js(env, sample.position));
  object.Set("orientation", to_js(env, sample.orientation));
  object.Set("linearVelocity", to_js(env, sample.linear_velocity));
  object.Set("angularVelocity", to_js(env, sample.angular_velocity));
  return object;
}

Napi::Object to_js(Napi::Env env, const core::TopicInfo & topic)
{
  auto types = Napi::Array::New(env, topic.types.size());
  for (std::uint32_t n = 0; n < topic.types.size(); ++n) {
    types.Set(n, topic.types[n]);
  }
  auto object = Napi::Object::New(env);
  object.Set("name", topic.name);
  object.Set("types", types);
  return object;
}

Napi::Object to_js(
  Napi::Env env, const core::Diagnostics & diagnostics, const core::QueueStats & queue)
{
  auto object = Napi::Object::New(env);
  object.Set("state", to_string(diagnostics.state));
  object.Set(
    "lastError",
    diagnostics.last_error.empty() ? env.Null() : Napi::String::New(env, diagnostics.last_error));
  object.Set("subscriptionId", diagnostics.subscription_id);
  object.Set("received", to_number(env, diagnostics.received));
  object.Set("rejected", to_number(env, diagnostics.rejected));
  object.Set("dropped", to_number(env, queue.dropped));
  object.Set("queueSize", to_number(env, queue.size));
  object.Set("queueCapacity", to_number(env, queue.capacity));
  object.Set("queueHighWaterMark", to_number(env, queue.high_water_mark));
  object.Set("matchedPublishers", to_number(env, diagnostics.matched_publishers));
  object.Set("incompatibleQos", to_number(env, diagnostics.incompatible_qos));
  return object;
}
}  // namespace rais::binding
