"""Stands in for Nav2: a real NavigateToPose action server, a node with parameters and a scan topic.

Reads commands from stdin: "abort" or "succeed" sends a goal that ends that way. Prints "ready", and
"done <goal ID>" after each goal. Ends when stdin closes.
"""

import sys
import threading

import rclpy
from nav2_msgs.action import NavigateToPose
from rclpy.action import ActionClient, ActionServer
from rclpy.executors import ExternalShutdownException, MultiThreadedExecutor
from rclpy.qos import qos_profile_sensor_data
from sensor_msgs.msg import LaserScan

outcome = "succeed"


def execute(goal):
    goal.abort() if outcome == "abort" else goal.succeed()
    return NavigateToPose.Result()


def commands(client):
    global outcome
    client.wait_for_server()
    print("ready", flush=True)
    for line in sys.stdin:
        outcome = line.strip()
        done = threading.Event()

        def on_goal(future):
            goal = future.result()
            goal.get_result_async().add_done_callback(lambda _: done.set())
            goals.append(bytes(goal.goal_id.uuid).hex())

        goals = []
        client.send_goal_async(NavigateToPose.Goal()).add_done_callback(on_goal)
        done.wait()
        print(f"done {goals[0]}", flush=True)
    rclpy.try_shutdown()


rclpy.init()
node = rclpy.create_node("controller_server")
node.declare_parameter("FollowPath.max_vel_x", 0.26)
node.declare_parameter("limit", float("inf"))
server = ActionServer(node, NavigateToPose, "/navigate_to_pose", execute)
client = ActionClient(node, NavigateToPose, "/navigate_to_pose")
scan = node.create_publisher(LaserScan, "/rais_test/scan", qos_profile_sensor_data)
node.create_timer(0.05, lambda: scan.publish(LaserScan()))
threading.Thread(target=commands, args=[client], daemon=True).start()
executor = MultiThreadedExecutor()
executor.add_node(node)
try:
    executor.spin()
except (KeyboardInterrupt, ExternalShutdownException):
    pass
