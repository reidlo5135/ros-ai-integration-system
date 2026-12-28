#ifndef ROIS__CORE__VERSION_HPP_
#define ROIS__CORE__VERSION_HPP_

namespace rois::core
{
// ROIS_VERSION comes from project(VERSION) through the core CMake target.
inline constexpr const char * VERSION = ROIS_VERSION;
}  // namespace rois::core

#endif  // ROIS__CORE__VERSION_HPP_
