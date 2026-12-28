#include "rois/runtime/environment.hpp"

#include <rmw/error_handling.h>
#include <rmw/rmw.h>

#include <stdexcept>

namespace rois::runtime
{
std::string rmw_implementation()
{
  const char * identifier = rmw_get_implementation_identifier();
  if (identifier == nullptr) {
    const std::string reason = rmw_get_error_string().str;
    rmw_reset_error();
    throw std::runtime_error("cannot load the RMW implementation: " + reason);
  }
  return identifier;
}
}  // namespace rois::runtime
