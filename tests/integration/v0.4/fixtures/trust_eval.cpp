// Judges scans, one by one and as a robot that is followed. All numbers are text:
//   width height resolution, then one line per row with 0 (free) or 1 (occupied) per cell
//   beams angle_min angle_increment range_min range_max
//   then any number of scans:
//     is_first  map_x map_y map_yaw  has_odometry odom_x odom_y odom_yaw  range...
// is_first starts a new drive. A range of 0 stands for no return. Answers every scan with:
//   level score residual valid fit match_fit offset yaw unexplained us  level score tags
// The first part is the verdict on this scan alone, the second that of the TrustEstimator.
#include <chrono>
#include <cstdio>
#include <iostream>
#include <optional>
#include <string>

#include "rais/analytics/localization_trust.hpp"

using namespace rais::analytics;

int main()
{
  std::ios::sync_with_stdio(false);
  OccupancyGrid grid;
  std::cin >> grid.width >> grid.height >> grid.resolution;
  std::string row;
  for (std::size_t i = 0; i < grid.height && std::cin >> row; ++i) {
    for (const char cell : row) {
      grid.cells.push_back(cell == '1' ? 100 : 0);
    }
  }
  const GridMap map(grid);
  TrustEstimator estimator;
  estimator.set_map(grid);
  std::size_t beams = 0;
  LaserScan scan;
  std::cin >> beams >> scan.angle_min >> scan.angle_increment >> scan.range_min >> scan.range_max;
  scan.ranges.resize(beams);

  bool is_first = false;
  bool has_odometry = false;
  double x[2];
  double y[2];
  double yaw[2];
  while (std::cin >> is_first >> x[0] >> y[0] >> yaw[0] >> has_odometry >> x[1] >> y[1] >> yaw[1]) {
    for (auto & range : scan.ranges) {
      std::cin >> range;
    }
    const Pose in_map = make_pose(x[0], y[0], yaw[0]);
    std::optional<Pose> in_odom;
    if (has_odometry) {
      in_odom = make_pose(x[1], y[1], yaw[1]);
    }
    const auto start = std::chrono::steady_clock::now();
    const ScanEvidence evidence = measure(map, scan, in_map);
    const LocalizationTrust alone = judge(evidence);
    const std::chrono::duration<double, std::micro> took = std::chrono::steady_clock::now() - start;
    if (is_first) {
      estimator.reset();
    }
    const LocalizationTrust followed = estimator.update(scan, in_map, in_odom, Pose::Identity());
    std::string tags;
    for (const EvidenceTag tag : followed.evidence_tags) {
      tags += (tags.empty() ? "" : ",") + std::string(to_string(tag));
    }
    std::printf(
      "%s %.6f %.6f %.6f %.6f %.6f %.6f %.6f %.6f %.0f %s %.6f %s\n", to_string(alone.level),
      alone.score.value_or(-1.0), alone.scan_match_residual_m.value_or(-1.0), evidence.valid,
      evidence.fit, evidence.match_fit, evidence.match_offset, evidence.match_yaw,
      evidence.unexplained, took.count(), to_string(followed.level), followed.score.value_or(-1.0),
      tags.empty() ? "-" : tags.c_str());
  }
  return 0;
}
