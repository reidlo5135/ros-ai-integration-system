#ifndef RAIS__CORE__TYPES_HPP_
#define RAIS__CORE__TYPES_HPP_

#include <cstddef>
#include <cstdint>
#include <optional>
#include <stdexcept>
#include <string>
#include <vector>

namespace rais::core
{
enum class ErrorCode
{
  INVALID_ARGUMENT,
  INVALID_STATE,
  NOT_FOUND,
  INTERNAL_ERROR
};

// The name that crosses the N-API boundary as the "code" of a JS Error.
inline const char * to_string(ErrorCode code)
{
  switch (code) {
    case ErrorCode::INVALID_ARGUMENT:
      return "INVALID_ARGUMENT";
    case ErrorCode::INVALID_STATE:
      return "INVALID_STATE";
    case ErrorCode::NOT_FOUND:
      return "NOT_FOUND";
    case ErrorCode::INTERNAL_ERROR:
      break;
  }
  return "INTERNAL_ERROR";
}

class Error : public std::runtime_error
{
public:
  Error(ErrorCode code, const std::string & message) : std::runtime_error(message), code_(code) {}
  ErrorCode code() const noexcept
  {
    return code_;
  }

private:
  ErrorCode code_;
};

struct TopicInfo
{
  std::string name;
  std::vector<std::string> types;
};

enum class Reliability
{
  RELIABLE,
  BEST_EFFORT
};

enum class Durability
{
  VOLATILE,
  TRANSIENT_LOCAL
};

struct QosProfile
{
  Reliability reliability{Reliability::RELIABLE};
  Durability durability{Durability::VOLATILE};
  std::size_t depth{10};
};

// Which clock wrote header.stamp. ROS does not say, so it comes from the topic configuration.
enum class SourceClock
{
  UNKNOWN,
  ROS,
  SYSTEM
};

struct SubscriptionSpec
{
  std::string topic;
  QosProfile qos{};
  SourceClock source_clock{SourceClock::UNKNOWN};
};

// Longer frame names are rejected, so one sample has a bounded size.
inline constexpr std::size_t MAX_FRAME_ID_LENGTH = 256;

struct Time
{
  std::int32_t sec{0};
  std::uint32_t nanosec{0};
};

struct Vector3
{
  double x{0.0};
  double y{0.0};
  double z{0.0};
};

struct Quaternion
{
  double x{0.0};
  double y{0.0};
  double z{0.0};
  double w{1.0};
};

struct OdometrySample
{
  std::uint32_t subscription_id{0};
  std::uint64_t sequence{0};  // per subscription, from 1, assigned before any check
  std::optional<Time> source_time;
  SourceClock source_clock{SourceClock::UNKNOWN};
  std::int64_t received_unix_ns{0};
  std::int64_t received_mono_ns{0};  // steady_clock, only comparable within one boot of one host
  std::string frame_id;
  std::string child_frame_id;
  Vector3 position;
  Quaternion orientation;
  Vector3 linear_velocity;
  Vector3 angular_velocity;
};
}  // namespace rais::core

#endif  // RAIS__CORE__TYPES_HPP_
