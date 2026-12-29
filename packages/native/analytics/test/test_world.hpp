#ifndef TEST_WORLD_HPP_
#define TEST_WORLD_HPP_

#include <cmath>
#include <numbers>
#include <vector>

#include "rais/analytics/grid_map.hpp"
#include "rais/analytics/scan_evidence.hpp"

namespace test_world
{
using rais::analytics::GridMap;
using rais::analytics::LaserScan;
using rais::analytics::OccupancyGrid;
using rais::analytics::Pose;

inline constexpr double DEGREE = std::numbers::pi / 180.0;

struct Box
{
  double x;
  double y;
  double width;
  double depth;
};

// The hall of the rule baseline of ros-with-ai, so that its unit tests can be repeated here.
inline const std::vector<Box> BOXES{
  {4.0, 3.0, 2.0, 1.0}, {9.0, 8.0, 1.0, 3.0}, {13.0, 2.0, 1.5, 1.5}};

inline OccupancyGrid draw(const std::vector<Box> & boxes, double resolution = 0.05)
{
  OccupancyGrid grid;
  grid.resolution = resolution;
  grid.width = static_cast<std::size_t>(std::lround(18.0 / resolution));
  grid.height = static_cast<std::size_t>(std::lround(14.0 / resolution));
  grid.cells.assign(grid.width * grid.height, 0);
  const auto fill = [&](double x, double y, double width, double depth) {
    for (std::size_t row = 0; row < grid.height; ++row) {
      for (std::size_t column = 0; column < grid.width; ++column) {
        const double cx = (static_cast<double>(column) + 0.5) * resolution;
        const double cy = (static_cast<double>(row) + 0.5) * resolution;
        if (cx > x && cx < x + width && cy > y && cy < y + depth) {
          grid.cells[row * grid.width + column] = 100;
        }
      }
    }
  };
  fill(0.0, 0.0, 18.0, 0.1);
  fill(0.0, 13.9, 18.0, 0.1);
  fill(0.0, 0.0, 0.1, 14.0);
  fill(17.9, 0.0, 0.1, 14.0);
  for (const auto & [x, y, width, depth] : boxes) {
    fill(x, y, width, depth);
  }
  return grid;
}

// What a sensor at the pose sees. A beam that hits nothing has the range infinity.
inline LaserScan look(const OccupancyGrid & grid, const Pose & sensor, double range_max = 8.0)
{
  const GridMap world(grid);
  LaserScan scan;
  scan.angle_min = -std::numbers::pi;
  scan.angle_increment = 2.0 * std::numbers::pi / 120.0;
  scan.range_min = 0.15;
  scan.range_max = range_max;
  const Pose in_grid = world.to_grid(sensor);
  for (int i = 0; i < 120; ++i) {
    const double heading =
      rais::analytics::yaw_of(in_grid) + scan.angle_min + i * scan.angle_increment;
    const double range = world.cast(in_grid.translation(), heading, range_max);
    scan.ranges.push_back(static_cast<float>(range < range_max ? range : INFINITY));
  }
  return scan;
}
}  // namespace test_world

#endif  // TEST_WORLD_HPP_
