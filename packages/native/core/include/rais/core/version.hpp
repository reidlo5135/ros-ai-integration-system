#ifndef RAIS__CORE__VERSION_HPP_
#define RAIS__CORE__VERSION_HPP_

namespace rais::core
{
// RAIS_VERSION comes from project(VERSION) through the core CMake target.
inline constexpr const char * VERSION = RAIS_VERSION;
}  // namespace rais::core

#endif  // RAIS__CORE__VERSION_HPP_
