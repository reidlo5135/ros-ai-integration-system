#ifndef RAIS__RUNTIME__ENVIRONMENT_HPP_
#define RAIS__RUNTIME__ENVIRONMENT_HPP_

#include <string>

namespace rais::runtime
{
// The RMW in use, such as "rmw_cyclonedds_cpp". Loads the RMW library if it is not loaded yet and
// throws std::runtime_error if that fails.
std::string rmw_implementation();
}  // namespace rais::runtime

#endif  // RAIS__RUNTIME__ENVIRONMENT_HPP_
