"""Chromium integration and layout checks using only synthetic data."""
import base64
import os
import threading
import unittest
from datetime import datetime
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from zoneinfo import ZoneInfo

from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
RESULTS = ROOT / "test-results"
TZ = ZoneInfo("Europe/Prague")


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def log_message(self, *_args):
        pass


class BrowserTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.url = f"http://127.0.0.1:{cls.server.server_port}/"
        cls.playwright = sync_playwright().start()
        cls.browser = cls.playwright.chromium.launch(
            executable_path=os.getenv("CHROMIUM_PATH"), headless=True)
        RESULTS.mkdir(exist_ok=True)

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.playwright.stop()
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join()

    def open(self, width=390):
        self.context = self.browser.new_context(
            viewport={"width": width, "height": 844}, device_scale_factor=1,
            is_mobile=True, has_touch=True, timezone_id="Europe/Prague", color_scheme="light")
        self.addCleanup(self.context.close)
        self.page = self.context.new_page()
        self.errors = []
        self.page.on("pageerror", lambda error: self.errors.append(str(error)))
        self.clock(2030, 1, 31, 23, 58)
        self.page.goto(self.url)
        expect(self.page.locator("#main")).not_to_have_attribute("inert", "")
        expect(self.page.locator("#date")).to_have_value("2030-01-31")

    def tearDown(self):
        if hasattr(self, "errors"):
            self.assertEqual(self.errors, [], "Unexpected browser JS errors")

    def clock(self, year, month, day, hour=0, minute=2):
        self.page.clock.set_fixed_time(datetime(year, month, day, hour, minute, tzinfo=TZ))

    def resume(self, event="focus"):
        self.page.evaluate("""event => {
            const target = event === 'visibilitychange' ? document : window;
            target.dispatchEvent(new Event(event));
        }""", event)

    def snapshot(self):
        # Read the actual IndexedDB database of this isolated browser context.
        return self.page.evaluate("""async () => {
            const {openDb, readSnapshot} = await import('./storage.mjs');
            const db = await openDb();
            try { return await readSnapshot(db); } finally { db.close(); }
        }""")

    def selected_date(self, value):
        expect(self.page.locator("#date")).to_have_value(value)

    def choose_date(self, value):
        self.page.locator("#date").fill(value)
        self.page.locator("#date").press("Tab")
        self.selected_date(value)

    def add_leg_press(self):
        self.page.locator("#add-exercise").click()
        self.page.locator("#search").fill("Leg Press")
        self.page.get_by_role("button", name="Add Leg Press", exact=True).click()
        return self.page.locator("#editor-leg-press .metrics")

    def back_from_history(self):
        self.page.locator("#history .back").click()

    def layout(self, width):
        self.open(width)
        metrics = self.add_leg_press()
        inputs = metrics.locator("input")
        self.assertEqual(inputs.count(), 3)
        for i, value in enumerate(("12", "100", "122,5")):
            expect(inputs.nth(i)).to_have_value("")
            inputs.nth(i).fill(value)
        # Actual button interactions prove that stepping is unchanged.
        metrics.get_by_role("button", name="Increase weight (kg) by 2.5 kg", exact=True).tap()
        expect(inputs.nth(2)).to_have_value("125")
        metrics.get_by_role("button", name="Decrease weight (kg) by 2.5 kg", exact=True).tap()
        expect(inputs.nth(2)).to_have_value("122,5")
        for i, (label, increased, original) in enumerate((("sets", "13", "12"), ("reps", "101", "100"))):
            metrics.get_by_role("button", name="Increase " + label, exact=True).tap()
            expect(inputs.nth(i)).to_have_value(increased)
            metrics.get_by_role("button", name="Decrease " + label, exact=True).tap()
            expect(inputs.nth(i)).to_have_value(original)
        self.page.locator("#editor-leg-press").scroll_into_view_if_needed()
        geometry = metrics.evaluate("""root => {
            const rect = node => {
                const {x, y, width, height, right, bottom} = node.getBoundingClientRect();
                return {x, y, width, height, right, bottom};
            };
            const fields = [...root.querySelectorAll('.metric')].map(field => {
                const input = field.querySelector('input');
                const style = getComputedStyle(input);
                // Measure the exact rendered font (including tabular numbers).
                const probe = document.createElement('span');
                Object.assign(probe.style, {
                    position: 'absolute', visibility: 'hidden', whiteSpace: 'pre',
                    font: style.font, fontVariantNumeric: style.fontVariantNumeric,
                    letterSpacing: style.letterSpacing
                });
                probe.textContent = input.value;
                document.body.append(probe);
                const textWidth = probe.getBoundingClientRect().width;
                probe.remove();
                return {
                    field: rect(field), control: rect(field.querySelector('.stepper')),
                    input: rect(input), textWidth, clientWidth: input.clientWidth,
                    buttons: [...field.querySelectorAll('button')].map(rect)
                };
            });
            return {root: rect(root), fields, viewport: document.documentElement.clientWidth,
                    documentWidth: document.documentElement.scrollWidth};
        }""")
        self.assertEqual(geometry["viewport"], width)
        self.assertLessEqual(geometry["documentWidth"], width)
        fields = geometry["fields"]
        self.assertAlmostEqual(fields[0]["field"]["y"], fields[1]["field"]["y"], delta=1)
        self.assertGreaterEqual(fields[2]["field"]["y"], fields[0]["field"]["bottom"])
        self.assertAlmostEqual(fields[2]["field"]["width"], geometry["root"]["width"], delta=1)
        for item in fields:
            field = item["field"]
            control = item["control"]
            inp = item["input"]
            left, right = item["buttons"]
            self.assertGreaterEqual(field["x"], 0)
            self.assertLessEqual(field["right"], width)
            self.assertGreaterEqual(item["clientWidth"], item["textWidth"] + 1)
            self.assertLessEqual(left["right"], inp["x"] + 0.01)
            self.assertLessEqual(inp["right"], right["x"] + 0.01)
            self.assertGreaterEqual(left["x"], control["x"])
            self.assertLessEqual(right["right"], control["right"])
            for button in item["buttons"]:
                self.assertGreaterEqual(button["width"], 44)
                self.assertGreaterEqual(button["height"], 44)
        print(f"Geometry {width}px: " + ", ".join(
            f"input {item['clientWidth']}px / text {item['textWidth']:.1f}px; "
            f"buttons {item['buttons'][0]['width']:.1f}x{item['buttons'][0]['height']:.1f}px"
            for item in fields), flush=True)
        # Preserve full-page visual evidence and a compact metrics screenshot.
        self.page.screenshot(path=str(RESULTS / f"mobile-{width}.png"), full_page=True)
        png = metrics.screenshot(path=str(RESULTS / f"metrics-{width}.png"))
        if os.getenv("CI"):
            # Synthetic cropped screenshot, useful for reviewing the CI run
            # without requiring permission to download the full-page artifact.
            print(f"VISUAL_PNG_{width}:" + base64.b64encode(png).decode("ascii"), flush=True)
        self.assertEqual(self.snapshot()["revision"], 0)

    def test_layout_320(self):
        self.layout(320)

    def test_layout_360(self):
        self.layout(360)

    def test_layout_390(self):
        self.layout(390)

    def test_clean_default_day_rollover(self):
        self.open()
        for date, event in [(1, "visibilitychange"), (2, "focus"), (3, "pageshow")]:
            self.clock(2030, 2, date)
            self.resume(event)
            self.selected_date(f"2030-02-{date:02}")
            expect(self.page.locator("#selected li")).to_have_count(0)
            expect(self.page.locator("#save")).to_be_disabled()
        self.assertEqual(self.snapshot(), {"revision": 0, "data": {
            "workouts": [], "customExercises": [], "pinnedIds": []}})

    def test_manual_historical_date_stays_selected(self):
        self.open()
        self.choose_date("2030-01-10")
        self.clock(2030, 2, 1)
        for event in ("visibilitychange", "focus", "pageshow"):
            self.resume(event)
            self.selected_date("2030-01-10")
        self.assertEqual(self.snapshot()["revision"], 0)
        # Explicitly selecting today re-enters the default-day mode.
        self.choose_date("2030-02-01")
        self.clock(2030, 2, 2)
        self.resume()
        self.selected_date("2030-02-02")

    def test_unsaved_workout_survives_midnight_and_saves_original_date(self):
        self.open()
        metrics = self.add_leg_press()
        for i, value in enumerate(("3", "12", "122,5")):
            metrics.locator("input").nth(i).fill(value)
        self.page.locator("#extras summary").click()
        self.page.locator("#duration input").fill("35")
        self.page.locator("#notes").fill("Synthetic unfinished workout")
        self.clock(2030, 2, 1)
        for event in ("visibilitychange", "focus", "pageshow"):
            self.resume(event)
            self.selected_date("2030-01-31")
            for i, value in enumerate(("3", "12", "122,5")):
                expect(metrics.locator("input").nth(i)).to_have_value(value)
            expect(self.page.locator("#duration input")).to_have_value("35")
            expect(self.page.locator("#notes")).to_have_value("Synthetic unfinished workout")
        self.assertEqual(self.snapshot()["revision"], 0)
        self.page.locator("#save").click()
        expect(self.page.locator("#history")).to_be_visible()
        saved = self.snapshot()
        self.assertEqual(saved["revision"], 1)
        self.assertEqual(saved["data"]["workouts"], [{
            "date": "2030-01-31", "durationMinutes": 35, "notes": "Synthetic unfinished workout",
            "exercises": [{"exerciseId": "leg-press", "sets": 3, "reps": 12, "weightKg": "122.5"}]}])
        self.resume()
        self.back_from_history()
        self.selected_date("2030-02-01")
        expect(self.page.locator("#selected li")).to_have_count(0)
        self.assertEqual(self.snapshot(), saved)

    def test_note_only_draft_and_unfinished_date_selection_are_preserved(self):
        self.open()
        self.page.locator("#extras summary").click()
        self.page.locator("#notes").fill("Synthetic note only")
        self.clock(2030, 2, 1)
        self.resume("visibilitychange")
        self.selected_date("2030-01-31")
        expect(self.page.locator("#notes")).to_have_value("Synthetic note only")
        self.assertEqual(self.snapshot()["revision"], 0)
        # Use a separate fresh page state for a not-yet-committed date input.
        self.page.once("dialog", lambda dialog: dialog.accept())
        self.choose_date("2030-02-01")
        self.page.locator("#date").evaluate("(node) => { node.value = ''; }")
        self.clock(2030, 2, 2)
        self.resume()
        self.selected_date("")
        self.assertEqual(self.snapshot()["revision"], 0)

    def test_saved_days_and_cache_survive_clean_rollover_and_offline_reload(self):
        self.open()
        # Save a synthetic future date; start again in the default current-day mode.
        self.choose_date("2030-02-01")
        self.add_leg_press().locator("input").nth(2).fill("122,5")
        self.page.locator("#save").click()
        expect(self.page.locator("#history")).to_be_visible()
        saved = self.snapshot()
        self.page.reload()
        self.selected_date("2030-01-31")
        self.clock(2030, 2, 1)
        self.resume("pageshow")
        self.selected_date("2030-02-01")
        expect(self.page.locator("#selected")).to_contain_text("122,5 kg")
        self.assertEqual(self.snapshot(), saved)
        self.page.evaluate("navigator.serviceWorker.ready.then(() => true)")
        if not self.page.evaluate("!!navigator.serviceWorker.controller"):
            self.page.reload()
        self.page.wait_for_function("!!navigator.serviceWorker.controller")
        self.assertIn("moj-fitness-shell-v5", self.page.evaluate("caches.keys()"))
        self.context.set_offline(True)
        self.page.reload()
        self.selected_date("2030-02-01")
        expect(self.page.locator("#selected")).to_contain_text("122,5 kg")
        self.assertEqual(self.snapshot(), saved)


if __name__ == "__main__":
    unittest.main(verbosity=2)
