"""The local preview must remain responsive to browser preconnections."""

import http.client
import socket
import threading
import unittest

from serve_dev import MockAPIRequestHandler, ReusableTCPServer


class PreviewServerTests(unittest.TestCase):
    def test_idle_connection_does_not_block_another_request(self):
        accepted = threading.Event()

        class ObservedServer(ReusableTCPServer):
            def get_request(self):
                connection = super().get_request()
                accepted.set()
                return connection

        with ObservedServer(("127.0.0.1", 0), MockAPIRequestHandler) as server:
            serving = threading.Thread(target=server.serve_forever, daemon=True)
            serving.start()
            idle = socket.create_connection(server.server_address, timeout=2)
            client = http.client.HTTPConnection(*server.server_address, timeout=2)
            try:
                self.assertTrue(accepted.wait(2), "Idle connection was not accepted")
                # Do not send any request on idle: browsers may preconnect this way.
                client.request("GET", "/api/me")
                response = client.getresponse()
                self.assertEqual(response.status, 200)
                self.assertIn(b'"athleteId": null', response.read())
            finally:
                client.close()
                idle.close()
                server.shutdown()
                serving.join(timeout=3)


def _built_course(route_id="draft"):
    """A small course in the shape the route builder saves (4-point gates plus a path)."""
    def quad(lat, lon):
        return [
            {"lat": lat + 0.0003, "lon": lon - 0.0001},
            {"lat": lat - 0.0003, "lon": lon - 0.0001},
            {"lat": lat - 0.0003, "lon": lon + 0.0001},
            {"lat": lat + 0.0003, "lon": lon + 0.0001},
        ]
    gates = [(52.0, 0.0), (52.0, 0.004), (52.0, 0.008)]
    return {
        "id": route_id,
        "name": "Builder test",
        "country": "GB",
        "center_lat": 52.0,
        "center_lon": 0.004,
        "distance_m": 548,
        "status": "provisional",
        "polygons": [
            {"name": n, "order": i, "points": quad(*g)}
            for i, (n, g) in enumerate(zip(["Start", "Gate 1", "Finish"], gates))
        ],
        "path": [{"lat": 52.0, "lon": 0.0}, {"lat": 52.0, "lon": 0.008}],
    }


class RouteBuilderMockTests(unittest.TestCase):
    """The dev server's mock of /api/me/routes and /api/routes/{id} (create.html, my-routes.html)."""

    def setUp(self):
        import serve_dev

        serve_dev.MOCK_ROUTES.clear()
        self.server = ReusableTCPServer(("127.0.0.1", 0), MockAPIRequestHandler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=3)

    def request(self, method, path, body=None, signed_in=True):
        import json

        client = http.client.HTTPConnection(*self.server.server_address, timeout=5)
        headers = {"Content-Type": "application/json"}
        if signed_in:
            headers["Cookie"] = "rn_mock_signed_in=1"
        client.request(method, path, body=json.dumps(body) if body is not None else None, headers=headers)
        res = client.getresponse()
        data = res.read()
        out = (res.status, dict(res.getheaders()), data)
        client.close()
        return out

    def test_signed_out_rower_cannot_save(self):
        status, _, _ = self.request("POST", "/api/me/routes", {"course": _built_course()}, signed_in=False)
        self.assertEqual(status, 401)

    def test_save_list_share_and_delete(self):
        import json

        status, _, data = self.request("POST", "/api/me/routes", {"course": _built_course(), "visibility": "private"})
        self.assertEqual(status, 201, data)
        route = json.loads(data)["route"]
        self.assertRegex(route["id"], r"^[A-Za-z0-9_-]{1,128}$")
        self.assertEqual(route["course"]["id"], route["id"])

        status, _, _ = self.request("GET", f"/api/routes/{route['id']}", signed_in=False)
        self.assertEqual(status, 404, "private courses are not public")

        status, _, _ = self.request("PUT", f"/api/me/routes/{route['id']}", {"visibility": "link"})
        self.assertEqual(status, 200)
        status, headers, data = self.request("GET", f"/api/routes/{route['id']}", signed_in=False)
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("Access-Control-Allow-Origin"), "*")
        self.assertEqual(json.loads(data)["name"], "Builder test")
        status, _, kml = self.request("GET", f"/api/routes/{route['id']}.kml", signed_in=False)
        self.assertEqual(status, 200)
        self.assertIn(b"<name>Path</name>", kml)

        status, _, data = self.request("GET", "/api/me/routes")
        self.assertEqual(len(json.loads(data)["routes"]), 1)
        status, _, _ = self.request("DELETE", f"/api/me/routes/{route['id']}")
        self.assertEqual(status, 200)
        status, _, data = self.request("GET", "/api/me/routes")
        self.assertEqual(json.loads(data)["routes"], [])

    def test_invalid_course_is_refused(self):
        course = _built_course()
        course["polygons"] = course["polygons"][:1]
        status, _, data = self.request("POST", "/api/me/routes", {"course": course})
        self.assertEqual(status, 400)
        self.assertIn(b"At least two polygons", data)


if __name__ == "__main__":
    unittest.main()


class ChallengeMockTests(unittest.TestCase):
    """The dev server's mock of challenges (challenges.html, organiser.html)."""

    setUp = RouteBuilderMockTests.setUp
    tearDown = RouteBuilderMockTests.tearDown
    request = RouteBuilderMockTests.request

    def test_a_new_challenge_does_not_take_a_sample_challenge_id(self):
        import json

        status, _, data = self.request("GET", "/api/challenges?status=active", signed_in=False)
        self.assertEqual(status, 200)
        listed = json.loads(data)
        samples = {c["id"] for c in (listed.get("challenges", listed) if isinstance(listed, dict) else listed)}
        self.assertIn("mock-ch-1", samples)

        client = http.client.HTTPConnection(*self.server.server_address, timeout=5)
        body = json.dumps({"name": "New one", "courseId": "142", "rowStart": "2027-01-01T00:00:00", "rowEnd": "2027-01-02T00:00:00", "submitEnd": "2027-01-03T00:00:00"})
        client.request("POST", "/api/organiser/challenges", body=body, headers={"Content-Type": "application/json", "Cookie": "rn_mock_signed_in=1; rn_mock_organizer=1"})
        res = client.getresponse()
        created = json.loads(res.read())
        client.close()
        self.assertIn(res.status, (200, 201), created)
        self.assertNotIn(created["id"], {"mock-ch-1", "mock-ch-2", "mock-ch-3"})

        status, _, data = self.request("GET", "/api/challenges/mock-ch-1", signed_in=False)
        self.assertEqual(json.loads(data)["name"], "Charles River March Speed Order")
