# rownative/courses

Community library of GPS-defined rowing courses for use with [CrewNerd](https://performancephones.com) and [rownative.icu](https://rownative.icu).

Each course is a set of GPS polygons (start, waypoints, finish) that define a measured rowing course. CrewNerd uses these to provide automatic course timing on the water.

## Using the courses

Browse and search courses at [rownative.icu](https://rownative.icu). Log in with your intervals.icu account to like courses and have them synced to CrewNerd. You can also calculate and save your times on courses using your OTW rowing workouts from intervals.icu.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for how to add courses, update existing ones, migrate from Rowsandall, and contribute code.

## Submitting a course

You can build a course on the map with the [route builder](https://rownative.icu/create.html) (start and finish, or a length, traced along the water from OpenStreetMap), submit one via the web form at [rownative.icu/submit](https://rownative.icu/submit), or by opening a pull request directly:

1. Fork this repository.
2. Add a JSON file to `courses/` following the schema in [`courses/SCHEMA.md`](courses/SCHEMA.md).
3. Open a pull request — automated validation will run and report any issues as a PR comment.
4. Once validation passes, a maintainer reviews and merges the PR, and the course appears on the map within minutes.

A course you build is yours alone (or anyone's you send its link to) until you choose **Submit to the library** on [My courses](https://rownative.icu/my-routes.html). That opens a pull request here like any other submission; the course goes on the public map once a maintainer has merged it. There is no way to publish a built course without that review.

New courses are assigned `status: provisional` until they have been used in a timed result or endorsed by a curator.

## Migrating from Rowsandall

If you have courses on Rowsandall, use the "Download my courses" button there to export a ZIP, then upload it at [rownative.icu/import](https://rownative.icu/import).

## Running validation locally
```bash
pip install -r scripts/requirements.txt
python scripts/validate_course.py courses/your-course.json
```

To audit every course for data-quality problems (oversized gates, routes stored as polygons, `distance_m` mismatches):

```bash
python scripts/audit_courses.py
```

## License

Course data: [Open Database License (ODbL) 1.0](LICENSE) — you are free to use, share, and adapt the data as long as you attribute and keep it open.

Scripts in `scripts/`: [MIT](LICENSE-CODE).
