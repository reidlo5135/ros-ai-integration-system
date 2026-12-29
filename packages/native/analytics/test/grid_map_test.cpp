#include "rais/analytics/grid_map.hpp"

#include <gtest/gtest.h>

#include <algorithm>
#include <cmath>
#include <limits>
#include <random>

#include "rais/core/types.hpp"
#include "test_world.hpp"

using rais::analytics::GridMap;
using rais::analytics::make_pose;
using rais::analytics::OccupancyGrid;
using rais::analytics::yaw_of;

namespace
{
OccupancyGrid empty(std::size_t width, std::size_t height, double resolution)
{
  OccupancyGrid grid;
  grid.width = width;
  grid.height = height;
  grid.resolution = resolution;
  grid.cells.assign(width * height, 0);
  return grid;
}
}  // namespace

// The transform is compared with the definition, on grids that are not square.
TEST(GridMap, DistancesAreExact)
{
  std::mt19937 random(1);
  for (const double share : {0.002, 0.05, 0.5}) {
    auto grid = empty(37, 23, 0.1);
    std::bernoulli_distribution occupied(share);
    for (auto & cell : grid.cells) {
      cell = occupied(random) ? 100 : -1;
    }
    grid.cells[5 * 37 + 30] = 65;
    const GridMap map(grid);
    for (int y = 0; y < 23; ++y) {
      for (int x = 0; x < 37; ++x) {
        double nearest = std::numeric_limits<double>::infinity();
        for (int oy = 0; oy < 23; ++oy) {
          for (int ox = 0; ox < 37; ++ox) {
            if (grid.cells[static_cast<std::size_t>(oy * 37 + ox)] >= 65) {
              nearest = std::min(nearest, 0.1 * std::hypot(ox - x, oy - y));
            }
          }
        }
        const Eigen::Vector2d center((x + 0.5) * 0.1, (y + 0.5) * 0.1);
        ASSERT_NEAR(map.distance_at(center), std::min(nearest, GridMap::MAX_DISTANCE), 1e-6);
      }
    }
  }
}

TEST(GridMap, KnowsNothingOutside)
{
  auto grid = empty(4, 4, 0.1);
  grid.cells[0] = 100;
  const GridMap map(grid);
  for (const auto & point :
       {Eigen::Vector2d(-0.01, 0.1), Eigen::Vector2d(0.1, 0.41), Eigen::Vector2d(NAN, 0.1),
        Eigen::Vector2d(INFINITY, 0.1), Eigen::Vector2d(1e300, 0.1)}) {
    EXPECT_EQ(map.distance_at(point), GridMap::MAX_DISTANCE);
    EXPECT_FALSE(map.agrees_at(point));
  }
  EXPECT_FALSE(GridMap(empty(4, 4, 0.1)).has_obstacles());
  EXPECT_TRUE(map.has_obstacles());
}

TEST(GridMap, CastsRays)
{
  const GridMap map(test_world::draw(test_world::BOXES));
  const Eigen::Vector2d from(2.0, 3.5);
  EXPECT_NEAR(map.cast(from, 0.0, 20.0), 2.0, 0.05);  // the box from x = 4
  EXPECT_NEAR(map.cast(from, EIGEN_PI, 20.0), 1.9, 0.05);
  EXPECT_NEAR(map.cast(from, EIGEN_PI / 2, 20.0), 10.4, 0.05);
  EXPECT_EQ(map.cast(from, 0.0, 1.5), 1.5);
  EXPECT_EQ(map.cast({-1.0, 3.0}, 0.0, 9.0), 9.0) << "starts outside";
  EXPECT_NEAR(map.cast({4.5, 3.5}, 0.0, 9.0), 0.0, 1e-9) << "starts inside of a box";
}

// Every beam is compared with steps so small that they cannot miss a cell by much.
TEST(GridMap, CastsLikeSmallSteps)
{
  const GridMap map(test_world::draw(test_world::BOXES));
  const Eigen::Vector2d from(7.0, 6.0);
  int missed_corners = 0;
  for (int i = 0; i < 720; ++i) {
    const double heading = i * EIGEN_PI / 360.0;
    double way = 0.0;
    while (map.distance_at(from + way * Eigen::Vector2d(std::cos(heading), std::sin(heading))) >
           0.0) {
      way += 0.002;
    }
    const double range = map.cast(from, heading, 30.0);
    EXPECT_GE(range, way - 0.003) << "at " << i / 2.0 << " degrees";
    missed_corners += range > way + 0.06 ? 1 : 0;
  }
  // A ray may pass a cell that it only touches at the corner.
  EXPECT_LE(missed_corners, 2);
}

TEST(GridMap, UsesTheOriginOfTheGrid)
{
  auto grid = empty(10, 10, 0.1);
  grid.cells[2 * 10 + 7] = 100;  // the cell at (0.75, 0.25) of the grid
  grid.origin = make_pose(5.0, -3.0, EIGEN_PI / 2);
  const GridMap map(grid);
  const auto in_grid = map.to_grid(make_pose(5.0 - 0.25, -3.0 + 0.75, EIGEN_PI));
  EXPECT_NEAR(in_grid.translation().x(), 0.75, 1e-9);
  EXPECT_NEAR(in_grid.translation().y(), 0.25, 1e-9);
  EXPECT_NEAR(yaw_of(in_grid), EIGEN_PI / 2, 1e-9);
  EXPECT_EQ(map.distance_at(in_grid.translation()), 0.0);
}

TEST(GridMap, RejectsAGridThatContradictsItself)
{
  auto wrong_size = empty(4, 4, 0.1);
  wrong_size.cells.pop_back();
  auto turned_to_nan = empty(4, 4, 0.1);
  turned_to_nan.origin.translation().x() = NAN;
  for (const auto & grid :
       {wrong_size, turned_to_nan, empty(0, 0, 0.1), empty(4, 4, 0.0), empty(4, 4, NAN)}) {
    try {
      const GridMap map(grid);
      ADD_FAILURE() << "accepted";
    } catch (const rais::core::Error & error) {
      EXPECT_EQ(error.code(), rais::core::ErrorCode::INVALID_ARGUMENT);
    }
  }
}
