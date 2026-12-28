#ifndef ROIS__CORE__DIAGNOSTICS__DIAGNOSTICS_HPP_
#define ROIS__CORE__DIAGNOSTICS__DIAGNOSTICS_HPP_

#include <string>

namespace rois::core
{
enum class RuntimeState
{
  RUNNING,
  STOPPED,
  FAILED
};

struct Diagnostics
{
  RuntimeState state{RuntimeState::STOPPED};
  std::string last_error{""};
};
}  // namespace rois::core

#endif  // ROIS__CORE__DIAGNOSTICS__DIAGNOSTICS_HPP_
