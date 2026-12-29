#ifndef RAIS__CORE__DIAGNOSTICS_HPP_
#define RAIS__CORE__DIAGNOSTICS_HPP_

#include <cstddef>
#include <cstdint>
#include <string>

namespace rais::core
{
enum class RuntimeState
{
  RUNNING,
  STOPPED,
  FAILED
};

// The subscription values describe the latest subscription and stay readable after it ends.
// Together they tell the reasons for "no data" apart: no publisher (both 0), incompatible QoS
// (incompatible_qos > 0), rejected input (rejected > 0). A full queue shows up in QueueStats.
struct Diagnostics
{
  RuntimeState state{RuntimeState::STOPPED};
  std::string last_error{""};

  std::uint32_t subscription_id{0};  // 0: nothing was subscribed yet
  std::uint64_t received{0};         // equals the last sequence
  std::uint64_t rejected{0};
  std::size_t matched_publishers{0};
  std::uint64_t incompatible_qos{0};
};
}  // namespace rais::core

#endif  // RAIS__CORE__DIAGNOSTICS_HPP_
