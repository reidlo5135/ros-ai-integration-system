#ifndef RAIS__ANALYTICS__GRID_MAP_HPP_
#define RAIS__ANALYTICS__GRID_MAP_HPP_

#include <Eigen/Geometry>
#include <cstddef>
#include <cstdint>
#include <vector>

namespace rais::analytics
{
// From the named frame to its parent, in m and rad.
using Pose = Eigen::Isometry2d;

Pose make_pose(double x, double y, double yaw);
double yaw_of(const Pose & pose);

// Laid out like nav_msgs/OccupancyGrid: row by row from the origin, -1 unknown, 0 free, 100 occupied.
struct OccupancyGrid
{
  std::size_t width{0};
  std::size_t height{0};
  double resolution{0.05};
  Pose origin{Pose::Identity()};  // the lower left corner in the map frame
  std::vector<std::int8_t> cells;
};

// An occupancy grid with the two lookups everything else needs: the distance to the nearest
// occupied cell, and ray casting. Costs one pass over the map to build and never changes.
class GridMap
{
public:
  // Beyond this a distance does not matter any more, and nothing is known outside the map.
  static constexpr double MAX_DISTANCE = 2.0;

  // Throws core::Error (INVALID_ARGUMENT) if the grid contradicts itself.
  explicit GridMap(const OccupancyGrid & grid, int occupied_from = 65);

  bool has_obstacles() const noexcept
  {
    return has_obstacles_;
  }
  double resolution() const noexcept
  {
    return resolution_;
  }
  // A beam that ends this close to an occupied cell agrees with it.
  double tolerance() const noexcept
  {
    return tolerance_;
  }

  // Every method below takes points and headings of the grid's own frame, which this leads to.
  Pose to_grid(const Pose & in_map) const
  {
    return to_grid_ * in_map;
  }
  double distance_at(const Eigen::Vector2d & point) const
  {
    const auto cell = index(point);
    return cell < 0 ? MAX_DISTANCE : distances_[static_cast<std::size_t>(cell)];
  }
  bool agrees_at(const Eigen::Vector2d & point) const
  {
    const auto cell = index(point);
    return cell >= 0 && agrees_[static_cast<std::size_t>(cell)] != 0;
  }
  // The way to the first occupied cell, or max_range if there is none before it.
  double cast(const Eigen::Vector2d & from, double heading, double max_range) const;

private:
  std::ptrdiff_t index(const Eigen::Vector2d & point) const
  {
    const Eigen::Vector2d cell = point * cells_per_m_;
    if (!(cell.x() >= 0.0 && cell.y() >= 0.0 && cell.x() < width_ && cell.y() < height_)) {
      return -1;
    }
    return static_cast<std::ptrdiff_t>(cell.y()) * static_cast<std::ptrdiff_t>(width_) +
           static_cast<std::ptrdiff_t>(cell.x());
  }

  double resolution_;
  double cells_per_m_;
  double tolerance_;
  double width_;
  double height_;
  bool has_obstacles_{false};
  Pose to_grid_;
  std::vector<float> distances_;
  std::vector<std::uint8_t> agrees_;
};
}  // namespace rais::analytics

#endif  // RAIS__ANALYTICS__GRID_MAP_HPP_
