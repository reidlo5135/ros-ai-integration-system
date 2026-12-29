// Judges single scans, to compare the rule with another implementation. All numbers are text:
//   width height resolution, then one line per row with 0 (free) or 1 (occupied) per cell
//   beams angle_min angle_increment range_min range_max
//   then any number of scans: x y yaw range...
// Answers every scan with: level fit unexplained match_offset match_yaw microseconds
#include <chrono>
#include <cstdio>
#include <iostream>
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
  std::size_t beams = 0;
  LaserScan scan;
  std::cin >> beams >> scan.angle_min >> scan.angle_increment >> scan.range_min >> scan.range_max;
  double x = 0.0;
  double y = 0.0;
  double yaw = 0.0;
  while (std::cin >> x >> y >> yaw) {
    scan.ranges.resize(beams);
    for (auto & range : scan.ranges) {
      std::cin >> range;  // 0 stands for no return
    }
    const auto start = std::chrono::steady_clock::now();
    const auto evidence = measure(map, scan, make_pose(x, y, yaw));
    const auto trust = judge(evidence);
    const std::chrono::duration<double, std::micro> took = std::chrono::steady_clock::now() - start;
    std::printf(
      "%s %.4f %.4f %.4f %.4f %.0f\n", to_string(trust.level), evidence.fit, evidence.unexplained,
      evidence.match_offset, evidence.match_yaw, took.count());
  }
  return 0;
}
