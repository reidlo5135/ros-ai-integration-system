#ifndef RAIS__ANALYTICS__SCAN_EVIDENCE_HPP_
#define RAIS__ANALYTICS__SCAN_EVIDENCE_HPP_

#include <cstddef>
#include <vector>

#include "rais/analytics/grid_map.hpp"

namespace rais::analytics
{
// Laid out like sensor_msgs/LaserScan. A range that is not finite, or outside the limits, means
// that nothing came back.
struct LaserScan
{
  double angle_min{0.0};
  double angle_increment{0.0};
  double range_min{0.0};
  double range_max{0.0};
  std::vector<float> ranges;
};

struct SearchOptions
{
  // How far around the estimate a better pose is looked for.
  double radius{1.5};
  // Longer scans are thinned out for the search, which takes nearly all of the time.
  std::size_t max_beams{180};
};

// What one scan says about one pose estimate. Shares are from 0 to 1.
struct ScanEvidence
{
  double valid{0.0};         // beams that hit something
  double fit{0.0};           // of these, the ones that end at a wall of the map
  double residual{0.0};      // root mean square of the distances to the nearest wall, in m
  double match_fit{0.0};     // the fit from the best pose nearby
  double match_offset{0.0};  // how far away that is, in m
  double match_yaw{0.0};     // and how much it is turned, in rad
  double unexplained{0.0};   // beams that the map cannot explain even from there

  double match_gain() const noexcept
  {
    return match_fit - fit;
  }
};

// The sensor pose is given in the frame of the map.
ScanEvidence measure(
  const GridMap & map, const LaserScan & scan, const Pose & sensor,
  const SearchOptions & options = {});
}  // namespace rais::analytics

#endif  // RAIS__ANALYTICS__SCAN_EVIDENCE_HPP_
