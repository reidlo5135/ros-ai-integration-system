#include "rais/analytics/grid_map.hpp"

#include <algorithm>
#include <cmath>
#include <limits>

#include "rais/core/types.hpp"

namespace rais::analytics
{
namespace
{
constexpr double FIT_DISTANCE = 0.10;

// The squared distance to the nearest zero, along one line (Felzenszwalb and Huttenlocher, 2012).
void transform_line(
  const std::vector<double> & values, std::size_t count, std::vector<double> & result,
  std::vector<std::size_t> & sites, std::vector<double> & borders)
{
  constexpr double INF = std::numeric_limits<double>::infinity();
  std::size_t last = 0;
  bool any = false;
  for (std::size_t q = 0; q < count; ++q) {
    if (values[q] == INF) {
      continue;
    }
    if (!any) {
      any = true;
      sites[0] = q;
      borders[0] = -INF;
      borders[1] = INF;
      continue;
    }
    const auto x = static_cast<double>(q);
    const auto crossing = [&](std::size_t site) {
      const auto s = static_cast<double>(site);
      return (values[q] + x * x - values[site] - s * s) / (2.0 * (x - s));
    };
    double border = crossing(sites[last]);
    while (border <= borders[last]) {
      --last;
      border = crossing(sites[last]);
    }
    ++last;
    sites[last] = q;
    borders[last] = border;
    borders[last + 1] = INF;
  }
  if (!any) {
    std::fill_n(result.begin(), count, INF);
    return;
  }
  std::size_t k = 0;
  for (std::size_t q = 0; q < count; ++q) {
    const auto x = static_cast<double>(q);
    while (borders[k + 1] < x) {
      ++k;
    }
    const double away = x - static_cast<double>(sites[k]);
    result[q] = away * away + values[sites[k]];
  }
}
}  // namespace

Pose make_pose(double x, double y, double yaw)
{
  return Eigen::Translation2d(x, y) * Eigen::Rotation2Dd(yaw);
}

double yaw_of(const Pose & pose)
{
  return std::atan2(pose.linear()(1, 0), pose.linear()(0, 0));
}

GridMap::GridMap(const OccupancyGrid & grid, int occupied_from)
: resolution_(grid.resolution),
  cells_per_m_(1.0 / grid.resolution),
  // On a coarse map the neighbouring cell must still count.
  tolerance_(std::max(FIT_DISTANCE, 1.5 * grid.resolution)),
  width_(static_cast<double>(grid.width)),
  height_(static_cast<double>(grid.height)),
  to_grid_(grid.origin.inverse())
{
  if (
    !(std::isfinite(grid.resolution) && grid.resolution > 0.0) || grid.width == 0 ||
    grid.height == 0 || grid.cells.size() / grid.width != grid.height ||
    grid.cells.size() % grid.width != 0 || !grid.origin.matrix().allFinite()) {
    throw core::Error(
      core::ErrorCode::INVALID_ARGUMENT, "The grid needs width * height cells and a resolution");
  }
  constexpr double INF = std::numeric_limits<double>::infinity();
  std::vector<double> squares(grid.cells.size());
  std::transform(grid.cells.begin(), grid.cells.end(), squares.begin(), [&](std::int8_t cell) {
    return cell >= occupied_from ? 0.0 : INF;
  });
  has_obstacles_ = std::find(squares.begin(), squares.end(), 0.0) != squares.end();

  const std::size_t longest = std::max(grid.width, grid.height);
  std::vector<double> line(longest);
  std::vector<double> result(longest);
  std::vector<std::size_t> sites(longest);
  std::vector<double> borders(longest + 1);
  const auto pass = [&](std::size_t lines, std::size_t count, std::size_t next, std::size_t step) {
    for (std::size_t i = 0; i < lines; ++i) {
      for (std::size_t q = 0; q < count; ++q) {
        line[q] = squares[i * next + q * step];
      }
      transform_line(line, count, result, sites, borders);
      for (std::size_t q = 0; q < count; ++q) {
        squares[i * next + q * step] = result[q];
      }
    }
  };
  pass(grid.width, grid.height, 1, grid.width);
  pass(grid.height, grid.width, grid.width, 1);

  distances_.resize(squares.size());
  agrees_.resize(squares.size());
  for (std::size_t i = 0; i < squares.size(); ++i) {
    const double distance = std::min(std::sqrt(squares[i]) * resolution_, MAX_DISTANCE);
    distances_[i] = static_cast<float>(distance);
    agrees_[i] = distance < tolerance_ ? 1 : 0;
  }
}

double GridMap::cast(const Eigen::Vector2d & from, double heading, double max_range) const
{
  const Eigen::Vector2d direction(std::cos(heading), std::sin(heading));
  const double smallest_step = 0.5 * resolution_;
  double way = 0.0;
  while (way < max_range) {
    const Eigen::Vector2d point = from + way * direction;
    const auto cell = index(point);
    if (cell < 0) {
      // From outside the ray may still enter the map, but the robot is inside of it.
      return max_range;
    }
    const double distance = distances_[static_cast<std::size_t>(cell)];
    if (distance == 0.0) {
      return way;
    }
    // Both ends of the distance are the centers of cells, so up to 1.5 cells may be missing.
    way += std::max(smallest_step, distance - 1.5 * resolution_);
  }
  return max_range;
}
}  // namespace rais::analytics
