"""Chromium integration and layout checks using only synthetic data."""
import json
import os
import subprocess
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
    legacy_files = None
    failed_path = None
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def do_GET(self):
        path = self.path.split("?")[0].lstrip("/") or "index.html"
        if path == self.failed_path:
            self.send_error(503)
            return
        if self.legacy_files and path in self.legacy_files:
            body = self.legacy_files[path]
            self.send_response(200)
            self.send_header("Content-Type", self.guess_type(path))
            self.send_header("Cache-Control", "no-cache")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        super().do_GET()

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
            try { return {schemaVersion:1, ...await readSnapshot(db)}; } finally { db.close(); }
        }""")

    def selected_date(self, value):
        expect(self.page.locator("#date")).to_have_value(value)

    def choose_date(self, value):
        self.page.locator("#date").fill(value)
        self.page.locator("#date").press("Tab")
        self.selected_date(value)

    def menu(self, page):
        self.page.locator("#menu-toggle").click()
        self.page.locator(f'#menu [data-page="{page}"]').click()
        expect(self.page.locator("#" + page)).to_be_visible()

    def select_exercise(self, name):
        self.page.locator("#add-exercise").click()
        expect(self.page.locator("#add")).to_be_visible()
        self.page.locator("#search").fill(name)
        self.page.get_by_role("button", name="Select " + name, exact=True).click()
        self.page.locator("#add-confirm").click()
        expect(self.page.locator("#editor")).to_be_visible()
        return self.page.locator("#metrics")

    def add_leg_press(self):
        return self.select_exercise("Leg Press")

    def confirm_exercise(self):
        self.page.locator("#confirm-exercise").click()
        expect(self.page.locator("#workout")).to_be_visible()

    def back_from_history(self):
        self.page.locator("#history .back").click()
        expect(self.page.locator("#workout")).to_be_visible()

    def seed(self, data):
        self.page.evaluate("""async data => {
            const {openDb, readSnapshot, writeSnapshot} = await import('./storage.mjs');
            const db = await openDb();
            try { const current = await readSnapshot(db); await writeSnapshot(db, current.revision, data); }
            finally { db.close(); }
        }""", data)
        self.page.reload()
        expect(self.page.locator("#main")).not_to_have_attribute("inert", "")

    def assert_layout(self, width):
        geometry = self.page.evaluate("""() => {
            const visible = node => node.getClientRects().length > 0;
            const controls = [...document.querySelectorAll('button,input,select,textarea,summary')]
                .filter(visible).map(node => {
                    const r = node.getBoundingClientRect();
                    return {w:r.width,h:r.height,x:r.x,right:r.right,label:node.getAttribute('aria-label') || node.textContent};
                });
            return {viewport:document.documentElement.clientWidth,
                documentWidth:document.documentElement.scrollWidth,controls};
        }""")
        self.assertEqual(geometry["viewport"], width)
        self.assertLessEqual(geometry["documentWidth"], width)
        for c in geometry["controls"]:
            self.assertGreaterEqual(c["w"], 44, c)
            self.assertGreaterEqual(c["h"], 44, c)
            self.assertGreaterEqual(c["x"], -0.1, c)
            self.assertLessEqual(c["right"], width + 0.1, c)

    def screenshot(self, screen, width):
        self.assert_layout(width)
        self.page.screenshot(path=str(RESULTS / f"{screen}-{width}.png"), full_page=True, animations="disabled")

    def assert_hip_catalog_rows(self):
        # Assert what Chromium actually renders, paired with the action's ID.
        rows = self.page.locator("#catalog-list .catalog-row").evaluate_all("""rows =>
            rows.map(row => ({
                name: row.querySelector('span').textContent,
                id: row.querySelector('button[aria-pressed]').dataset.exerciseId
            })).filter(row => row.id.startsWith('hip-') || row.name.startsWith('Hip '))""")
        self.assertEqual(rows, [
            {"name": "Hip Abductor", "id": "hip-abductor"},
            {"name": "Hip Adductor", "id": "hip-adductor"},
        ])
        expect(self.page.get_by_text("Hip Abductor", exact=True)).to_be_visible()
        expect(self.page.get_by_text("Hip Adductor", exact=True)).to_be_visible()

    def layout(self, width):
        self.open(width)
        self.seed({
            "workouts": [{"date":"2030-01-30","durationMinutes":45,"notes":"Synthetic prior workout",
                "exercises":[{"exerciseId":"leg-press","sets":3,"reps":12,"weightKg":"100"}]}],
            "customExercises":[{"id":"custom-00000000-0000-4000-8000-000000000001","name":"Hip Thrust","categoryId":"glutes"}],
            "pinnedIds":["leg-press","lat-pulldown","machine-chest-press","seated-cable-row"]})
        before = self.snapshot()
        self.page.locator("#add-exercise").click()
        self.page.get_by_role("button", name="Select Leg Press", exact=True).click()
        self.screenshot("add-favorites", width)
        self.page.locator("#add-all").click()
        expect(self.page.locator("#add-categories")).to_be_visible()
        self.page.locator("#add-categories").get_by_role("button", name="Legs", exact=True).click()
        expect(self.page.get_by_role("button",name="Select Hip Adductor",exact=True)).to_be_visible()
        self.screenshot("add-all", width)
        self.page.locator("#add-favorites").click()
        expect(self.page.locator("#add-categories")).to_be_hidden()
        self.page.locator("#custom summary").click()
        self.page.locator('#custom-form input[name="exerciseName"]').fill("Synthetic example")
        self.screenshot("add-custom", width)
        self.page.locator('#custom-form input[name="exerciseName"]').fill("")
        self.page.locator("#custom summary").click()
        self.page.locator("#add-confirm").click()
        expect(self.page.locator("#editor")).to_be_visible()
        expect(self.page.locator("#last-logged")).to_contain_text("100 kg")
        metrics = self.page.locator("#metrics")
        inputs = metrics.locator("input")
        self.assertEqual(inputs.count(), 3)
        for i, value in enumerate(("12", "100", "122,5")):
            expect(inputs.nth(i)).to_have_value("")
            inputs.nth(i).fill(value)
        expect(inputs.nth(2)).to_have_attribute("inputmode", "decimal")
        expect(inputs.nth(0)).to_have_attribute("inputmode", "numeric")
        geometry = metrics.evaluate("""root => {
            const fields = [...root.querySelectorAll('.metric')].map(field => {
                const input = field.querySelector('input'), style = getComputedStyle(input);
                const probe = document.createElement('span');
                Object.assign(probe.style, {position:'absolute',visibility:'hidden',whiteSpace:'pre',
                    font:style.font,fontVariantNumeric:style.fontVariantNumeric});
                probe.textContent=input.value;
                document.body.append(probe);
                const textWidth=probe.getBoundingClientRect().width;
                probe.remove();
                const r=field.getBoundingClientRect();
                return {y:r.y,bottom:r.bottom,w:r.width, available:input.clientWidth-16,textWidth};
            });
            return {fields,w:root.getBoundingClientRect().width};
        }""")
        f=geometry["fields"]
        self.assertAlmostEqual(f[0]["y"], f[1]["y"], delta=1)
        self.assertGreaterEqual(f[2]["y"], f[0]["bottom"])
        self.assertAlmostEqual(f[2]["w"], geometry["w"], delta=1)
        for item in f: self.assertGreaterEqual(item["available"],item["textWidth"]+1)
        self.screenshot("editor", width)
        self.confirm_exercise()
        self.select_exercise("Lat Pulldown")
        for i,value in enumerate(("2","12","")):
            self.page.locator("#metrics input").nth(i).fill(value)
        self.confirm_exercise()
        self.select_exercise("Treadmill")
        expect(self.page.locator("#metrics input")).to_have_count(0)
        self.confirm_exercise()
        self.select_exercise("Dead Bug")
        self.confirm_exercise()
        shoulder = self.select_exercise("Dumbbell Shoulder Press")
        for i,value in enumerate(("1","3","5")):
            shoulder.locator("input").nth(i).fill(value)
        self.confirm_exercise()
        # Duration belongs to the full workout, not an individual cardio exercise.
        self.page.locator("#extras summary").click()
        self.page.locator("#duration input").fill("70")
        self.page.locator("#extras summary").click()
        self.screenshot("workout", width)
        self.menu("catalog")
        self.assert_hip_catalog_rows()
        self.screenshot("catalog", width)
        self.catalog_category("Glutes")
        expect(self.page.locator("#catalog-list .catalog-row > span")).to_have_text(["Cable Glute Kickback","Frog Pumps","Hip Thrust"])
        self.screenshot("catalog-glutes", width)
        self.open_custom_management("Hip Thrust")
        self.screenshot("catalog-glutes-management", width)
        self.assertEqual(self.snapshot(), before)
        self.page.locator("#nav-back").click()
        expect(self.page.locator("#workout")).to_be_visible()
        self.page.locator("#note-details summary").click()
        self.page.locator("#notes").fill("Synthetic workout note.\nSecond line of the note.")
        self.page.locator("#note-details summary").click()
        self.page.locator("#save").click()
        expect(self.page.locator("#history")).to_be_visible()
        expect(self.page.locator("#sessions details[open] .history-notes")).to_be_visible()
        self.screenshot("history-notes", width)
        self.page.locator("#sessions details[open]").get_by_role("button", name="Edit workout").click()
        expect(self.page.locator("#save")).to_have_text("Save changes")
        expect(self.page.locator("#delete-workout")).to_be_visible()
        self.screenshot("edit-workout", width)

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
        self.assertEqual(self.snapshot(), {"revision": 0, "schemaVersion": 1, "data": {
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
        self.confirm_exercise()
        self.page.locator("#extras summary").click()
        self.page.locator("#duration input").fill("35")
        self.page.locator("#note-details summary").click()
        self.page.locator("#notes").fill("Synthetic unfinished workout")
        self.clock(2030, 2, 1)
        for event in ("visibilitychange", "focus", "pageshow"):
            self.resume(event)
            self.selected_date("2030-01-31")
            expect(self.page.locator("#selected")).to_contain_text("3 × 12 · 122,5 kg")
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
        self.page.locator("#note-details summary").click()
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
        self.confirm_exercise()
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
        self.assertIn("moj-fitness-shell-v8-add-guide", self.page.evaluate("caches.keys()"))
        self.context.set_offline(True)
        self.page.reload()
        self.selected_date("2030-02-01")
        expect(self.page.locator("#selected")).to_contain_text("122,5 kg")
        self.assertEqual(self.snapshot(), saved)

    def test_selection_cancel_confirm_edit_and_remove(self):
        self.open()
        self.page.locator("#add-exercise").click()
        self.page.locator("#search").fill("Leg Press")
        self.page.get_by_role("button", name="Select Leg Press", exact=True).click()
        expect(self.page.locator("#selected li")).to_have_count(0)
        self.assertEqual(self.snapshot()["revision"], 0)
        self.page.locator("#add-confirm").click()
        self.page.locator("#metrics input").nth(2).fill("122,5")
        self.page.locator("#cancel-exercise").click()
        expect(self.page.locator("#add")).to_be_visible()
        expect(self.page.locator("#selected li")).to_have_count(0)
        self.page.locator("#add-confirm").click()
        expect(self.page.locator("#metrics input").nth(2)).to_have_value("")
        self.page.locator("#metrics input").nth(2).fill("122,5")
        self.confirm_exercise()
        expect(self.page.locator("#selected li")).to_have_count(1)
        self.page.locator("#selected .card-copy").click()
        expect(self.page.locator("#workout")).to_be_visible()
        self.page.get_by_role("button",name="Edit Leg Press",exact=True).click()
        self.page.locator("#metrics input").nth(2).fill("150,5")
        self.page.locator("#cancel-exercise").click()
        expect(self.page.locator("#selected")).to_contain_text("122,5 kg")
        self.page.get_by_role("button",name="Edit Leg Press",exact=True).click()
        self.page.locator("#metrics input").nth(2).fill("bad")
        self.page.locator("#confirm-exercise").click()
        expect(self.page.locator("#editor-error")).to_be_visible()
        self.page.locator("#metrics input").nth(2).fill("125")
        self.confirm_exercise()
        expect(self.page.locator("#selected")).to_contain_text("125 kg")
        self.page.locator("#add-exercise").click()
        self.page.locator("#search").fill("Leg Press")
        expect(self.page.get_by_role("button",name="Select Leg Press (already added)",exact=True)).to_be_disabled()
        expect(self.page.locator("#add-confirm")).to_be_disabled()
        self.page.locator("#nav-back").click()
        self.page.get_by_role("button",name="Edit Leg Press",exact=True).click()
        self.page.locator("#remove-exercise").click()
        self.page.locator("#confirm button[value=cancel]").click()
        expect(self.page.locator("#editor")).to_be_visible()
        expect(self.page.locator("#selected li")).to_have_count(1)
        self.page.locator("#remove-exercise").click()
        self.page.locator("#confirm-yes").click()
        expect(self.page.locator("#workout")).to_be_visible()
        expect(self.page.locator("#selected li")).to_have_count(0)
        self.assertEqual(self.snapshot()["revision"],0)

    def test_browser_back_and_catalog_preserve_draft(self):
        self.open()
        self.add_leg_press().locator("input").nth(2).fill("122,5")
        self.confirm_exercise()
        self.page.locator("#note-details summary").click()
        self.page.locator("#notes").fill("Synthetic draft")
        self.page.get_by_role("button",name="Edit Leg Press",exact=True).click()
        self.page.locator("#metrics input").nth(2).fill("125")
        self.page.once("dialog",lambda d:d.dismiss())
        self.page.go_back()
        self.page.wait_for_function("history.state.page === 'editor' && !document.querySelector('#main').inert")
        expect(self.page.locator("#editor")).to_be_visible()
        expect(self.page.locator("#metrics input").nth(2)).to_have_value("125")
        self.page.once("dialog",lambda d:d.accept())
        self.page.go_back()
        expect(self.page.locator("#workout")).to_be_visible()
        expect(self.page.locator("#selected")).to_contain_text("122,5 kg")
        self.menu("catalog")
        self.page.get_by_role("button",name="Pin Leg Extension",exact=True).click()
        expect(self.page.get_by_role("button",name="Unpin Leg Extension",exact=True)).to_be_visible()
        self.page.locator("#custom summary").click()
        self.page.locator('#custom-form input[name="exerciseName"]').fill("Synthetic custom exercise")
        self.page.locator("#custom-form button[type=submit]").click()
        expect(self.page.get_by_role("button",name="Pin Synthetic custom exercise")).to_be_visible()
        self.page.go_back()
        expect(self.page.locator("#workout")).to_be_visible()
        expect(self.page.locator("#notes")).to_have_value("Synthetic draft")
        expect(self.page.locator("#selected li")).to_have_count(1)
        self.page.locator("#add-exercise").click()
        self.page.get_by_role("button",name="Select Leg Extension",exact=True).click()
        self.page.locator("#add-all").click()
        self.page.locator("#add-categories").get_by_role("button",name="Back",exact=True).click()
        expect(self.page.locator("#add-confirm")).to_be_disabled()
        self.page.go_back()
        expect(self.page.locator("#workout")).to_be_visible()
        self.menu("catalog")
        self.page.get_by_role("button",name="Unpin Leg Extension",exact=True).click()
        expect(self.page.get_by_role("button",name="Pin Leg Extension",exact=True)).to_be_visible()
        self.page.locator("#nav-back").click()
        expect(self.page.locator("#workout")).to_be_visible()
        self.page.locator("#add-exercise").click()
        expect(self.page.locator("#add")).to_be_visible()
        expect(self.page.locator("#add-confirm")).to_be_disabled()
        self.page.locator("#nav-back").click()
        self.page.once("dialog",lambda d:d.dismiss())
        self.page.locator("#date").fill("2030-01-01")
        self.selected_date("2030-01-31")
        expect(self.page.locator("#selected")).to_contain_text("122,5 kg")
        saved=self.snapshot()
        self.assertEqual(saved["data"]["workouts"],[])
        self.assertEqual(len(saved["data"]["customExercises"]),1)
        self.assertEqual(saved["data"]["pinnedIds"],[])

    def test_hip_exercises_have_distinct_rendered_names_and_saved_ids(self):
        self.open(390)
        self.menu("catalog")
        self.assert_hip_catalog_rows()
        # Prove both buttons use independent IDs, not just distinct labels.
        self.page.get_by_role("button", name="Pin Hip Abductor", exact=True).click()
        expect(self.page.get_by_role("button", name="Unpin Hip Abductor", exact=True)).to_be_visible()
        expect(self.page.get_by_role("button", name="Pin Hip Adductor", exact=True)).to_be_visible()
        self.assertEqual(self.snapshot()["data"]["pinnedIds"], ["hip-abductor"])
        self.screenshot("catalog-hip-verified", 390)
        self.page.get_by_role("button", name="Pin Hip Adductor", exact=True).click()
        expect(self.page.get_by_role("button", name="Unpin Hip Adductor", exact=True)).to_be_visible()
        self.assertEqual(self.snapshot()["data"]["pinnedIds"], ["hip-abductor", "hip-adductor"])
        self.page.get_by_role("button", name="Unpin Hip Abductor", exact=True).click()
        expect(self.page.get_by_role("button", name="Pin Hip Abductor", exact=True)).to_be_visible()
        expect(self.page.get_by_role("button", name="Unpin Hip Adductor", exact=True)).to_be_visible()
        self.assertEqual(self.snapshot()["data"]["pinnedIds"], ["hip-adductor"])
        self.page.locator("#nav-back").click()
        expect(self.page.locator("#workout")).to_be_visible()
        # Search, select, and confirm each exercise separately. Their distinct
        # synthetic weights must follow the original ID into IndexedDB.
        for name, value in [("Hip Abductor", "25"), ("Hip Adductor", "30")]:
            metrics = self.select_exercise(name)
            expect(self.page.locator("#exercise-title")).to_have_text(name)
            metrics.locator("input").nth(2).fill(value)
            self.confirm_exercise()
        self.assertEqual(self.snapshot()["data"]["workouts"], [])
        self.page.locator("#save").click()
        expect(self.page.locator("#history")).to_be_visible()
        saved = self.snapshot()["data"]
        self.assertEqual(saved["pinnedIds"], ["hip-adductor"])
        self.assertEqual(saved["workouts"][0]["exercises"], [
            {"exerciseId": "hip-abductor", "sets": None, "reps": None, "weightKg": "25"},
            {"exerciseId": "hip-adductor", "sets": None, "reps": None, "weightKg": "30"},
        ])

    def test_pending_new_editor_survives_midnight(self):
        self.open()
        self.add_leg_press().locator("input").nth(2).fill("122,5")
        self.clock(2030,2,1)
        self.resume("visibilitychange")
        self.selected_date("2030-01-31")
        expect(self.page.locator("#metrics input").nth(2)).to_have_value("122,5")
        self.confirm_exercise()
        self.selected_date("2030-01-31")
        self.assertEqual(self.snapshot()["revision"],0)

    def test_old_json_history_cardio_and_custom_export_roundtrip(self):
        self.open()
        old={"workouts":[{"date":"2030-01-20","durationMinutes":60,"notes":"Synthetic historical note",
            "exercises":[{"exerciseId":"treadmill","sets":2,"reps":3,"weightKg":"0"},
            {"exerciseId":"leg-press","sets":3,"reps":12,"weightKg":"122.5"}]}],
            "customExercises":[{"id":"custom-00000000-0000-4000-8000-000000000001","name":"Synthetic custom","categoryId":"legs"}],
            "pinnedIds":["treadmill","custom-00000000-0000-4000-8000-000000000001"]}
        self.menu("backup")
        backup={"app":"moj-fitness","schemaVersion":1,"exportedAt":"2030-01-21T00:00:00.000Z","data":old}
        self.page.locator("#restore-file").set_input_files({"name":"synthetic.json","mimeType":"application/json","buffer":json.dumps(backup).encode()})
        expect(self.page.locator("#confirm")).to_be_visible()
        self.page.locator("#confirm-yes").click()
        expect(self.page.locator("#history")).to_be_visible()
        self.assertEqual(self.snapshot()["data"],old)
        self.page.locator("#sessions summary").click()
        self.page.get_by_role("button",name="Edit workout").click()
        expect(self.page.locator("#workout")).to_be_visible()
        self.selected_date("2030-01-20")
        self.page.get_by_role("button",name="Edit Treadmill").click()
        expect(self.page.locator("#metrics input")).to_have_count(0)
        expect(self.page.locator("#cardio-legacy")).to_contain_text("0 kg")
        self.confirm_exercise()
        self.page.get_by_role("button",name="Edit Treadmill").click()
        self.page.locator("#remove-exercise").click()
        self.page.locator("#confirm-yes").click()
        expect(self.page.locator("#workout")).to_be_visible()
        self.select_exercise("Treadmill")
        self.confirm_exercise()
        self.page.get_by_role("button",name="Edit Leg Press").click()
        self.page.locator("#metrics input").nth(2).fill("125")
        self.confirm_exercise()
        self.page.locator("#save").click()
        expect(self.page.locator("#history")).to_be_visible()
        after=self.snapshot()["data"]
        self.assertEqual(after["customExercises"],old["customExercises"])
        self.assertEqual(after["pinnedIds"],old["pinnedIds"])
        workout=after["workouts"][0]
        self.assertEqual(workout["date"],"2030-01-20")
        self.assertEqual(workout["durationMinutes"],60)
        self.assertEqual(workout["notes"],"Synthetic historical note")
        self.assertEqual(next(x for x in workout["exercises"] if x["exerciseId"]=="treadmill"),old["workouts"][0]["exercises"][0])
        self.back_from_history()
        self.menu("backup")
        with self.page.expect_download() as download:
            self.page.locator("#export").click()
        exported=json.loads(download.value.path().read_text())
        self.assertEqual(exported["schemaVersion"],1)
        self.assertEqual(exported["data"],after)
        self.page.locator("#restore-file").set_input_files({"name":"invalid.json","mimeType":"application/json","buffer":b"{}"})
        expect(self.page.locator("#backup-error")).to_be_visible()
        self.assertEqual(self.snapshot()["data"],after)

    def verify_cache_upgrade(self, baseline, old_version):
        # Serve the team's actual deployed older app, then update the same
        # local origin to v8. All records are synthetic fixtures.
        old_cache=f"moj-fitness-shell-v{old_version}"
        files=["index.html","styles.css","app.mjs","model.mjs","storage.mjs","manifest.webmanifest","sw.js",
               "icons/icon-192.png","icons/icon-512.png","icons/icon-maskable-192.png","icons/icon-maskable-512.png"]
        Handler.legacy_files={name:subprocess.check_output(["git","show",baseline+":"+name],cwd=ROOT) for name in files}
        self.addCleanup(setattr,Handler,"legacy_files",None)
        self.open()
        self.page.evaluate("navigator.serviceWorker.ready.then(() => true)")
        self.page.reload()
        self.page.wait_for_function("!!navigator.serviceWorker.controller")
        self.assertIn(old_cache,self.page.evaluate("caches.keys()"))
        if old_version in (7, "7.1", "7.2"):
            self.menu("catalog")
            self.page.get_by_role("button",name="Pin Leg Extension",exact=True).click()
            expect(self.page.get_by_role("button",name="Unpin Leg Extension",exact=True)).to_be_visible()
            self.page.locator("#custom summary").click()
            self.page.locator('#custom-form input[name="exerciseName"]').fill("Synthetic upgrade custom")
            self.page.locator("#custom-form button[type=submit]").click()
            expect(self.page.get_by_role("button",name="Pin Synthetic upgrade custom",exact=True)).to_be_visible()
            self.page.get_by_role("button",name="Pin Synthetic upgrade custom",exact=True).click()
            expect(self.page.get_by_role("button",name="Unpin Synthetic upgrade custom",exact=True)).to_be_visible()
            self.page.locator("#nav-back").click()
            expect(self.page.locator("#workout")).to_be_visible()
        # Use the original UI of each baseline, not synthesized saved storage.
        if old_version == 5:
            self.page.locator("#add-exercise").click()
            self.page.locator("#search").fill("Leg Press")
            self.page.get_by_role("button",name="Add Leg Press",exact=True).click()
            self.page.locator("#editor-leg-press .metrics input").nth(2).fill("122,5")
        else:
            self.add_leg_press().locator("input").nth(2).fill("122,5")
            self.confirm_exercise()
        self.page.locator("#save").click()
        expect(self.page.locator("#history")).to_be_visible()
        saved=self.snapshot()
        Handler.legacy_files=None
        self.page.evaluate("navigator.serviceWorker.getRegistration().then(r=>r.update()).then(()=>true)")
        self.page.wait_for_function("navigator.serviceWorker.getRegistration().then(r=>!!r.waiting)")
        self.assertIn(old_cache,self.page.evaluate("caches.keys()"))
        self.assertIn("moj-fitness-shell-v8-add-guide",self.page.evaluate("caches.keys()"))
        if old_version == 5:
            expect(self.page.locator("#library")).to_have_count(1)
        elif old_version == 6:
            expect(self.page.locator("#delete-workout")).to_have_count(0)
        elif old_version == 7:
            expect(self.page.locator("#view-catalog")).to_have_count(1)
            expect(self.page.locator("#add-all")).to_have_count(0)
        else:
            expect(self.page.locator("#add-all")).to_have_count(1)
            if old_version == "7.2":
                expect(self.page.locator("#page-title")).to_have_attribute("tabindex", "-1")
            else:
                expect(self.page.locator("#page-title")).not_to_have_attribute("tabindex", "-1")
        self.assertEqual(self.snapshot(),saved)
        # Observe CacheStorage from a separate tab. The retiring worker may stop
        # during activation, so its execution context cannot reliably poll itself.
        self.page.close()
        self.page=self.context.new_page()
        self.wait_for_cache_removal(old_cache)
        self.page.on("pageerror",lambda error:self.errors.append(str(error)))
        self.clock(2030,1,31,23,58)
        self.page.goto(self.url + "?after-upgrade=1")
        expect(self.page.locator("#selected")).to_contain_text("122,5 kg")
        expect(self.page.locator("#add-confirm")).to_have_count(1)
        expect(self.page.locator("#add-all")).to_have_count(1)
        expect(self.page.locator("#delete-workout")).to_be_visible()
        self.assertEqual(self.snapshot(),saved)
        self.context.set_offline(True)
        self.page.reload()
        expect(self.page.locator("#selected")).to_contain_text("122,5 kg")
        self.assertEqual(self.snapshot(),saved)
        if old_version in (7, "7.1", "7.2"):
            self.page.locator("#add-exercise").click()
            expect(self.page.get_by_role("button",name="Select Synthetic upgrade custom",exact=True)).to_be_visible()
            self.page.locator("#add-all").click()
            expect(self.page.get_by_role("button",name="Select Leg Extension",exact=True)).to_be_visible()
            expect(self.page.get_by_role("button",name="Select Leg Press (already added)",exact=True)).to_be_disabled()
            expect(self.page.get_by_role("button",name="Select Synthetic upgrade custom",exact=True)).to_be_visible()
            self.assertEqual(self.snapshot(),saved)

    def wait_for_cache_removal(self, old_cache):
        # A same-origin document can observe cache activation without starting
        # the app or executing inside a worker that is about to be retired.
        probe = self.url + "cache-activation-probe"
        self.page.route(probe, lambda route: route.fulfill(content_type="text/html", body="<!doctype html>"))
        self.page.goto(probe, wait_until="domcontentloaded")
        self.page.wait_for_function("""async key => {
            const registration = await navigator.serviceWorker.getRegistration();
            return registration?.active?.state === 'activated' &&
                !registration.waiting && !(await caches.has(key));
        }""", arg=old_cache)

    def test_cache_update_waits_for_old_client_and_keeps_data(self):
        self.verify_cache_upgrade("0abb0a5cfc8af7c48c6dbed185a0f682e817067c", 5)

    def test_upgrade_from_v6_keeps_data(self):
        self.verify_cache_upgrade("1c0ba14bc97239e170d0a3d06a1dec1565970da7", 6)

    def test_upgrade_from_v7_keeps_workout_custom_exercises_and_favorites(self):
        self.verify_cache_upgrade("c6d6d388620b27d1ca50f459c99a96bc955d9fc5", 7)

    def test_upgrade_from_v71_keeps_data_and_focus_works_offline(self):
        self.verify_cache_upgrade("8dcc08739021fa156aa99fd5abfc360ead3cccd3", "7.1")
        # The previous helper ends on the offline exercise picker.
        expect(self.page.locator("#page-title")).to_have_attribute("tabindex", "-1")
        self.page.locator("#nav-back").click()
        self.assert_screen_focus("workout", "Moj fitness")

    def test_upgrade_from_v72_keeps_legacy_custom_and_browses_glutes_offline(self):
        self.verify_cache_upgrade("4b28017900b3578df45aea590408a4c0a15060fb", "7.2")
        self.page.locator("#add-categories").get_by_role("button",name="Glutes",exact=True).click()
        expect(self.page.locator("#choices .choice")).to_have_count(2)
        expect(self.page.get_by_role("button",name="Select Cable Glute Kickback",exact=True)).to_be_visible()
        expect(self.page.get_by_role("button",name="Select Frog Pumps",exact=True)).to_be_visible()
        self.assertEqual(self.snapshot()["data"]["customExercises"][0]["categoryId"],"legs")

    def catalog_category(self, name):
        self.page.locator("#categories").get_by_role("button",name=name,exact=True).click()
        expect(self.page.locator("#categories").get_by_role("button",name=name,exact=True)).to_have_attribute("aria-pressed","true")

    def custom_fixture(self):
        customs=[{"id":f"custom-00000000-0000-4000-8000-{i:012d}","name":name,"categoryId":category}
                 for i,(name,category) in enumerate([
                     ("Hip Thrust","legs"),("Glute Bridge","legs"),("Glute Bridge Machine","legs"),
                     ("Cable Glute Kickback","legs"),("Synthetic unused","glutes")],1)]
        return {"customExercises":customs,"pinnedIds":[customs[0]["id"],customs[4]["id"],"leg-press"],
                "workouts":[{"date":"2030-01-20","durationMinutes":45,"notes":"Synthetic historical workout",
                             "exercises":[{"exerciseId":customs[0]["id"],"sets":3,"reps":10,"weightKg":"27.5"}]}]}

    def open_custom_management(self, name):
        toggle=self.page.locator('.custom-management summary[aria-label="Manage '+name+'"]')
        toggle.click()
        panel=toggle.locator("..")
        expect(panel).to_have_attribute("open","")
        expect(panel).to_be_visible()
        return panel

    def test_move_legacy_custom_with_history_favorite_cancel_and_backup_roundtrip(self):
        self.open()
        data=self.custom_fixture()
        # Import a real schema-1 shape identical to the older application.
        legacy={**data,"customExercises":[{**e,"categoryId":"legs"} for e in data["customExercises"]]}
        self.menu("backup")
        fixture={"app":"moj-fitness","schemaVersion":1,"exportedAt":"2030-01-21T00:00:00.000Z","data":legacy}
        self.page.locator("#restore-file").set_input_files({"name":"synthetic-old.json","mimeType":"application/json","buffer":json.dumps(fixture).encode()})
        self.page.locator("#confirm-yes").click()
        expect(self.page.locator("#history")).to_be_visible()
        before=self.snapshot()
        self.assertEqual(before["data"],legacy)
        self.back_from_history()
        self.menu("catalog")
        self.catalog_category("Glutes")
        expect(self.page.locator("#catalog-list .catalog-row > span")).to_have_text(["Cable Glute Kickback","Frog Pumps"])
        self.catalog_category("Legs")
        panel=self.open_custom_management("Hip Thrust")
        panel.get_by_role("combobox", name="Category for ", exact=False).select_option("glutes")
        panel.get_by_role("button",name="Cancel",exact=True).click()
        self.assertEqual(self.snapshot(),before)
        panel=self.open_custom_management("Hip Thrust")
        expect(panel.get_by_role("combobox", name="Category for ", exact=False)).to_have_value("legs")
        panel.get_by_role("combobox", name="Category for ", exact=False).select_option("glutes")
        panel.get_by_role("button",name="Save category",exact=True).click()
        expect(self.page.locator("#message")).to_have_text("Hip Thrust moved to Glutes.")
        self.assertEqual(self.snapshot(),{"revision":before["revision"]+1,"schemaVersion":1,"data":{**legacy,
            "customExercises":[{**legacy["customExercises"][0],"categoryId":"glutes"},*legacy["customExercises"][1:]]}})
        expect(self.page.get_by_role("button",name="Unpin Hip Thrust",exact=True)).to_be_visible()
        expect(self.page.locator('.custom-management summary[aria-label="Manage Hip Thrust"]')).to_be_focused()
        self.catalog_category("Legs")
        expect(self.page.locator('.custom-management summary[aria-label="Manage Hip Thrust"]')).to_have_count(0)
        expect(self.page.locator('.custom-management summary[aria-label="Manage Glute Bridge"]')).to_be_visible()
        expect(self.page.locator('.custom-management summary[aria-label="Manage Glute Bridge Machine"]')).to_be_visible()
        self.page.locator("#nav-back").click()
        self.menu("history")
        self.page.locator("#sessions summary").click()
        expect(self.page.locator("#sessions details[open] li")).to_contain_text("Hip Thrust")
        expect(self.page.locator("#sessions details[open] li")).to_contain_text("3 × 10 · 27,5 kg")
        self.back_from_history()
        self.page.locator("#add-exercise").click()
        expect(self.page.get_by_role("button",name="Select Hip Thrust",exact=True)).to_be_visible()
        self.page.get_by_role("button",name="Select Hip Thrust",exact=True).click()
        self.page.locator("#add-confirm").click()
        expect(self.page.locator("#last-logged")).to_contain_text("27,5 kg")
        self.page.locator("#cancel-exercise").click()
        self.page.locator("#nav-back").click()
        self.menu("backup")
        with self.page.expect_download() as download:
            self.page.locator("#export").click()
        exported=json.loads(download.value.path().read_text())
        self.assertEqual(exported["schemaVersion"],1)
        self.assertEqual(exported["data"],self.snapshot()["data"])

    def test_custom_move_rejects_builtin_and_custom_name_collisions(self):
        self.open()
        data=self.custom_fixture()
        data["customExercises"].append({"id":"custom-00000000-0000-4000-8000-000000000006","name":"HIP THRUST","categoryId":"glutes"})
        self.seed(data)
        before=self.snapshot()
        self.menu("catalog")
        for name in ("Hip Thrust","Cable Glute Kickback"):
            panel=self.open_custom_management(name)
            panel.get_by_role("combobox", name="Category for ", exact=False).select_option("glutes")
            panel.get_by_role("button",name="Save category",exact=True).click()
            expect(panel.locator(".error")).to_contain_text("already exists")
            self.assertEqual(self.snapshot(),before)
            panel.get_by_role("button",name="Cancel",exact=True).click()

    def test_glutes_builtins_can_be_selected_saved_and_restored(self):
        self.open(320)
        self.page.locator("#add-exercise").click()
        self.page.locator("#add-all").click()
        self.page.locator("#add-categories").get_by_role("button",name="Glutes",exact=True).click()
        expect(self.page.locator("#choices .choice")).to_have_count(2)
        for i,name in enumerate(("Cable Glute Kickback","Frog Pumps")):
            if i:
                self.page.locator("#add-exercise").click()
                self.page.locator("#add-all").click()
                self.page.locator("#add-categories").get_by_role("button",name="Glutes",exact=True).click()
            self.page.get_by_role("button",name="Select "+name,exact=True).click()
            self.page.locator("#add-confirm").click()
            self.page.locator("#metrics input").first.fill("2")
            self.confirm_exercise()
        self.page.locator("#save").click()
        expect(self.page.locator("#history")).to_be_visible()
        saved=self.snapshot()
        self.assertEqual([e["exerciseId"] for e in saved["data"]["workouts"][0]["exercises"]],
                         ["cable-glute-kickback","frog-pumps"])
        self.page.reload()
        expect(self.page.locator("#selected")).to_contain_text("Cable Glute Kickback")
        expect(self.page.locator("#selected")).to_contain_text("Frog Pumps")
        self.assertEqual(self.snapshot(),saved)

    def test_custom_deletion_cancel_unused_atomic_favorite_and_history_protection(self):
        self.open()
        data=self.custom_fixture()
        self.seed(data)
        before=self.snapshot()
        self.menu("catalog")
        expect(self.page.locator('.custom-management summary[aria-label="Manage Leg Press"]')).to_have_count(0)
        panel=self.open_custom_management("Hip Thrust")
        panel.get_by_role("button",name="Delete Hip Thrust",exact=True).click()
        expect(panel.locator(".error")).to_contain_text("saved workout")
        expect(self.page.locator("#confirm")).to_be_hidden()
        self.assertEqual(self.snapshot(),before)
        self.catalog_category("Glutes")
        panel=self.open_custom_management("Synthetic unused")
        trigger=panel.get_by_role("button",name="Delete Synthetic unused",exact=True)
        trigger.click()
        expect(self.page.locator("#confirm-message")).to_contain_text("Synthetic unused")
        expect(self.page.locator("#confirm button[value=cancel]")).to_be_focused()
        self.page.locator("#confirm button[value=cancel]").click()
        expect(trigger).to_be_focused()
        self.assertEqual(self.snapshot(),before)
        trigger.click()
        self.page.locator("#confirm-yes").click()
        expect(self.page.locator("#message")).to_have_text("Synthetic unused deleted.")
        expect(self.page.locator('.custom-management summary[aria-label="Manage Synthetic unused"]')).to_have_count(0)
        self.assertEqual(self.snapshot(),{"revision":before["revision"]+1,"schemaVersion":1,"data":{**data,
            "customExercises":data["customExercises"][:-1],"pinnedIds":[data["pinnedIds"][0],"leg-press"]}})
        self.page.locator("#nav-back").click()
        self.page.locator("#add-exercise").click()
        expect(self.page.get_by_role("button",name="Select Synthetic unused",exact=True)).to_have_count(0)
        expect(self.page.get_by_role("button",name="Select Hip Thrust",exact=True)).to_be_visible()

    def test_custom_delete_blocked_by_draft_even_if_not_in_saved_history(self):
        self.open()
        self.seed(self.custom_fixture())
        before=self.snapshot()
        self.select_exercise("Glute Bridge").locator("input").nth(2).fill("12,5")
        self.confirm_exercise()
        self.menu("catalog")
        panel=self.open_custom_management("Glute Bridge")
        panel.get_by_role("button",name="Delete Glute Bridge",exact=True).click()
        expect(panel.locator(".error")).to_contain_text("current workout draft")
        self.assertEqual(self.snapshot(),before)
        # Moving is permitted and must not discard the draft.
        panel.get_by_role("combobox", name="Category for ", exact=False).select_option("glutes")
        panel.get_by_role("button",name="Save category",exact=True).click()
        expect(self.page.locator("#message")).to_have_text("Glute Bridge moved to Glutes.")
        self.page.locator("#nav-back").click()
        expect(self.page.locator("#selected")).to_contain_text("Glute Bridge")
        expect(self.page.locator("#selected")).to_contain_text("12,5 kg")
        self.page.locator("#save").click()
        expect(self.page.locator("#history")).to_be_visible()
        self.assertEqual(self.snapshot()["data"]["workouts"][-1]["exercises"][0]["exerciseId"],before["data"]["customExercises"][1]["id"])

    def test_custom_move_and_delete_abort_real_indexeddb_transaction(self):
        self.open()
        data=self.custom_fixture()
        self.seed(data)
        before=self.snapshot()
        self.menu("catalog")
        self.page.evaluate("""() => {
            const original = IDBObjectStore.prototype.put;
            window.customAbortCount = 0;
            IDBObjectStore.prototype.put = function(value, key) {
                const request = original.call(this, value, key);
                if (key === 'snapshot') { window.customAbortCount++; this.transaction.abort(); }
                return request;
            };
            window.restoreCustomPut = () => { IDBObjectStore.prototype.put = original; };
        }""")
        try:
            panel=self.open_custom_management("Glute Bridge")
            panel.get_by_role("combobox", name="Category for ", exact=False).select_option("glutes")
            panel.get_by_role("button",name="Save category",exact=True).click()
            expect(self.page.locator("#message")).to_contain_text("existing saved data is unchanged")
            self.assertEqual(self.snapshot(),before)
            expect(panel).to_be_visible()
            self.catalog_category("Glutes")
            panel=self.open_custom_management("Synthetic unused")
            panel.get_by_role("button",name="Delete Synthetic unused",exact=True).click()
            self.page.locator("#confirm-yes").click()
            self.page.wait_for_function("window.customAbortCount === 2")
            expect(self.page.locator("#message")).to_contain_text("existing saved data is unchanged")
            expect(self.page.locator("#main")).not_to_have_attribute("inert","")
            self.assertEqual(self.snapshot(),before)
            self.assertEqual(self.page.evaluate("window.customAbortCount"),2)
            expect(panel.get_by_role("button",name="Delete Synthetic unused",exact=True)).to_be_focused()
        finally:
            self.page.evaluate("window.restoreCustomPut()")

    def test_custom_delete_conflict_after_confirmation_keeps_newer_reference(self):
        self.open()
        data=self.custom_fixture()
        self.seed(data)
        before=self.snapshot()
        self.menu("catalog")
        self.catalog_category("Glutes")
        panel=self.open_custom_management("Synthetic unused")
        panel.get_by_role("button",name="Delete Synthetic unused",exact=True).click()
        other=self.context.new_page()
        other.goto(self.url)
        expect(other.locator("#main")).not_to_have_attribute("inert","")
        other.locator("#add-exercise").click()
        other.get_by_role("button",name="Select Synthetic unused",exact=True).click()
        other.locator("#add-confirm").click()
        other.locator("#confirm-exercise").click()
        other.locator("#save").click()
        expect(other.locator("#history")).to_be_visible()
        other.close()
        self.page.locator("#confirm-yes").click()
        expect(self.page.locator("#message")).to_contain_text("Nothing was overwritten.")
        after=self.snapshot()
        self.assertEqual(after["revision"],before["revision"]+1)
        self.assertEqual(after["data"]["customExercises"],before["data"]["customExercises"])
        self.assertEqual(after["data"]["pinnedIds"],before["data"]["pinnedIds"])
        self.assertEqual(after["data"]["workouts"][0],before["data"]["workouts"][0])
        self.assertEqual(after["data"]["workouts"][-1]["exercises"][0]["exerciseId"],data["customExercises"][-1]["id"])

    def assert_screen_focus(self, screen, title):
        expect(self.page.locator("#" + screen)).to_be_visible()
        heading = self.page.locator("#page-title")
        expect(heading).to_have_text(title)
        expect(heading).to_be_focused()
        self.assertTrue(heading.evaluate("""node => node.isConnected &&
            !node.closest('[hidden], [inert]') && !!node.getClientRects().length"""))
        self.assertEqual(self.page.evaluate("Math.round(window.scrollY)"), 0)

    def test_navigation_focus_keyboard_back_editor_cancel_confirm_and_save(self):
        self.open(320)
        self.page.locator("#add-exercise").press("Enter")
        self.assert_screen_focus("add", "Add exercise")
        self.page.keyboard.press("Tab")
        # The heading is not in the normal tab order, but leads into the screen.
        expect(self.page.locator("#search")).to_be_focused()
        self.page.locator("#search").fill("Leg Press")
        self.page.get_by_role("button",name="Select Leg Press",exact=True).press("Enter")
        self.page.locator("#add-confirm").press("Enter")
        self.assert_screen_focus("editor", "Edit exercise")
        self.page.locator("#metrics input").nth(2).fill("22,5")
        self.page.locator("#cancel-exercise").press("Enter")
        self.assert_screen_focus("add", "Add exercise")
        self.page.locator("#add-confirm").press("Enter")
        self.assert_screen_focus("editor", "Edit exercise")
        field=self.page.locator("#metrics input").nth(2)
        field.fill("17,5")
        self.page.once("dialog",lambda d:d.dismiss())
        self.page.go_back()
        self.page.wait_for_function("history.state.page === 'editor' && !document.querySelector('#main').inert")
        expect(field).to_be_focused()
        self.page.once("dialog",lambda d:d.accept())
        self.page.go_back()
        self.assert_screen_focus("add", "Add exercise")
        self.page.locator("#add-confirm").press("Enter")
        self.assert_screen_focus("editor", "Edit exercise")
        field.fill("25")
        self.page.locator("#confirm-exercise").press("Enter")
        self.assert_screen_focus("workout", "Moj fitness")
        expect(self.page.locator("#page-title")).to_have_attribute("aria-describedby","today-title")
        expect(self.page.locator("#selected")).to_contain_text("25 kg")
        self.page.get_by_role("button",name="Edit Leg Press",exact=True).press("Enter")
        self.assert_screen_focus("editor", "Edit exercise")
        self.page.locator("#cancel-exercise").press("Enter")
        self.assert_screen_focus("workout", "Moj fitness")
        self.page.locator("#save").press("Enter")
        self.assert_screen_focus("history", "History")
        self.page.locator("#history .back").press("Enter")
        self.assert_screen_focus("workout", "Moj fitness")
        self.menu("catalog")
        self.assert_screen_focus("catalog", "Exercise catalog")
        self.page.locator("#nav-back").press("Enter")
        self.assert_screen_focus("workout", "Moj fitness")

    def test_picker_focus_stays_on_controls_and_scroll_does_not_jump(self):
        self.open(320)
        self.page.set_viewport_size({"width":320,"height":400})
        self.page.locator("#add-exercise").click()
        self.assert_screen_focus("add", "Add exercise")
        self.page.locator("#add-all").press("Enter")
        expect(self.page.locator("#add-all")).to_be_focused()
        chip=self.page.locator("#add-categories").get_by_role("button",name="Back",exact=True)
        chip.press("Enter")
        expect(chip).to_be_focused()
        self.page.locator("#add-favorites").press("Enter")
        expect(self.page.locator("#add-favorites")).to_be_focused()
        search=self.page.locator("#search")
        search.fill("hip")
        expect(search).to_be_focused()
        expect(self.page.get_by_role("button",name="Select Hip Adductor",exact=True)).to_be_visible()
        self.page.locator("#add-all").press("Enter")
        expect(self.page.locator("#add-all")).to_be_focused()
        search.fill("")
        self.page.locator("#add-categories").get_by_role("button",name="Legs",exact=True).click()
        row=self.page.get_by_role("button",name="Select Goblet Squat",exact=True)
        row.scroll_into_view_if_needed()
        before=self.page.evaluate("window.scrollY")
        self.assertGreater(before,0)
        row.click()
        expect(row).to_be_focused()
        self.assertLessEqual(abs(self.page.evaluate("window.scrollY")-before),1)
        self.page.locator("#add-confirm").click()
        self.assert_screen_focus("editor", "Edit exercise")
        self.page.locator("#cancel-exercise").click()
        self.assert_screen_focus("add", "Add exercise")
        self.page.evaluate("""() => {
            window.navigationFocusEvents = [];
            document.querySelector('#page-title').addEventListener('focus', event => {
                window.navigationFocusEvents.push(event.target.textContent);
            });
        }""")
        self.page.go_back()
        self.assert_screen_focus("workout", "Moj fitness")
        self.assertEqual(self.page.evaluate("window.navigationFocusEvents"), ["Moj fitness"])

    def test_modal_focus_cancel_escape_accept_and_hidden_file_opener(self):
        self.open(320)
        self.open_delete_target()
        self.page.set_viewport_size({"width":320,"height":400})
        trigger=self.page.locator("#delete-workout")
        trigger.scroll_into_view_if_needed()
        before=self.page.evaluate("window.scrollY")
        self.assertGreater(before,0)
        original=self.snapshot()
        trigger.click()
        cancel=self.page.locator("#confirm button[value=cancel]")
        expect(cancel).to_be_focused()
        self.page.keyboard.press("Escape")
        expect(trigger).to_be_focused()
        self.assertLessEqual(abs(self.page.evaluate("window.scrollY")-before),1)
        self.assertEqual(self.snapshot(),original)
        trigger.click()
        expect(cancel).to_be_focused()
        cancel.press("Enter")
        expect(trigger).to_be_focused()
        trigger.click()
        self.page.locator("#confirm-yes").press("Enter")
        self.assert_screen_focus("history", "History")
        self.page.locator("#history .back").click()
        self.assert_screen_focus("workout", "Moj fitness")
        self.menu("backup")
        self.assert_screen_focus("backup", "Backup & restore")
        data=self.snapshot()["data"]
        fixture={"app":"moj-fitness","schemaVersion":1,"exportedAt":"2030-01-21T00:00:00.000Z","data":data}
        self.page.locator("#restore-file").set_input_files({"name":"synthetic.json","mimeType":"application/json","buffer":json.dumps(fixture).encode()})
        expect(cancel).to_be_focused()
        cancel.click()
        expect(self.page.locator("#choose-backup")).to_be_focused()
        self.page.locator("#restore-file").set_input_files({"name":"synthetic.json","mimeType":"application/json","buffer":json.dumps(fixture).encode()})
        expect(cancel).to_be_focused()
        self.page.locator("#confirm-yes").click()
        self.assert_screen_focus("history", "History")
        self.assertEqual(self.snapshot()["data"],data)

    def test_stale_tab_save_does_not_overwrite_data_or_draft(self):
        self.open()
        self.add_leg_press().locator("input").nth(2).fill("122,5")
        self.confirm_exercise()
        other=self.context.new_page()
        other.goto(self.url)
        expect(other.locator("#main")).not_to_have_attribute("inert","")
        other.locator("#menu-toggle").click()
        other.locator('#menu [data-page="catalog"]').click()
        other.get_by_role("button",name="Pin Leg Extension",exact=True).click()
        expect(other.get_by_role("button",name="Unpin Leg Extension",exact=True)).to_be_visible()
        other.close()
        self.page.locator("#save").click()
        expect(self.page.locator("#message")).to_contain_text("Nothing was overwritten.")
        expect(self.page.locator("#selected")).to_contain_text("122,5 kg")
        expect(self.page.locator("#workout")).to_be_visible()
        self.assertEqual(self.snapshot()["data"]["workouts"],[])
        self.assertEqual(self.snapshot()["data"]["pinnedIds"],["leg-extension"])

    def test_compact_cards_hide_empty_values_and_keep_entered_summary(self):
        self.open(320)
        for name in ("Dead Bug", "Treadmill"):
            self.select_exercise(name)
            self.confirm_exercise()
        for name, values in [("Lat Pulldown", ("2","12","")), ("Dumbbell Shoulder Press", ("1","3","5"))]:
            inputs = self.select_exercise(name).locator("input")
            for i, value in enumerate(values):
                inputs.nth(i).fill(value)
            self.confirm_exercise()
        cards = self.page.locator("#selected .workout-card")
        expect(cards).to_have_count(4)
        for i, name in enumerate(("Dead Bug","Treadmill")):
            expect(cards.nth(i).locator(".card-copy")).to_have_text(name)
            expect(cards.nth(i).locator("small")).to_have_count(0)
            self.assertLessEqual(cards.nth(i).bounding_box()["height"], 56)
        expect(cards.nth(2).locator("small")).to_have_text("2 × 12")
        expect(cards.nth(3).locator("small")).to_have_text("1 × 3 · 5 kg")
        for i in (2,3):
            self.assertGreater(cards.nth(i).bounding_box()["height"], cards.nth(0).bounding_box()["height"])
        self.assert_layout(320)
        self.assertEqual(self.snapshot()["revision"],0)
        expect(self.page.locator("#delete-workout")).to_be_hidden()

    def test_favorites_excludes_recent_but_search_includes_every_exercise(self):
        self.open()
        self.seed({
            "workouts":[{"date":"2030-01-30","durationMinutes":45,"notes":"",
                "exercises":[{"exerciseId":"lat-pulldown","sets":2,"reps":12,"weightKg":None}]}],
            "customExercises":[],"pinnedIds":[]})
        before=self.snapshot()
        self.page.locator("#add-exercise").click()
        expect(self.page.locator("#choices-title")).to_have_text("Favorites")
        expect(self.page.locator("#no-match")).to_have_text("No favorite exercises yet.")
        expect(self.page.locator("#choices li")).to_have_count(0)
        self.page.locator("#nav-back").click()
        expect(self.page.locator("#workout")).to_be_visible()
        self.menu("catalog")
        self.page.get_by_role("button",name="Pin Leg Press",exact=True).click()
        expect(self.page.get_by_role("button",name="Unpin Leg Press",exact=True)).to_be_visible()
        self.page.locator("#nav-back").click()
        expect(self.page.locator("#workout")).to_be_visible()
        self.page.locator("#add-exercise").click()
        expect(self.page.locator("#choices li")).to_have_count(1)
        expect(self.page.get_by_role("button",name="Select Leg Press",exact=True)).to_be_visible()
        expect(self.page.get_by_role("button",name="Select Lat Pulldown",exact=True)).to_have_count(0)
        self.page.locator("#search").fill("Lat Pulldown")
        expect(self.page.locator("#choices-title")).to_have_text("Search results")
        self.page.get_by_role("button",name="Select Lat Pulldown",exact=True).click()
        expect(self.page.locator("#selected li")).to_have_count(0)
        self.assertEqual(self.snapshot()["data"]["workouts"],before["data"]["workouts"])
        self.page.locator("#add-confirm").click()
        self.confirm_exercise()
        self.page.locator("#add-exercise").click()
        self.page.locator("#search").fill("Lat Pulldown")
        expect(self.page.get_by_role("button",name="Select Lat Pulldown (already added)",exact=True)).to_be_disabled()
        expect(self.page.locator("#add-confirm")).to_be_disabled()
        self.assertEqual(self.snapshot()["data"]["workouts"],before["data"]["workouts"])

    def test_browse_nonfavorite_without_search_save_and_restore_history(self):
        self.open(320)
        self.seed({"workouts": [], "customExercises": [], "pinnedIds": ["lat-pulldown"]})
        before = self.snapshot()
        self.page.locator("#add-exercise").click()
        expect(self.page.locator("#add-favorites")).to_have_attribute("aria-pressed", "true")
        expect(self.page.locator("#view-catalog")).to_have_count(0)
        expect(self.page.get_by_role("button",name="Select Leg Extension",exact=True)).to_have_count(0)
        self.page.locator("#add-all").click()
        expect(self.page.locator("#add-all")).to_have_attribute("aria-pressed", "true")
        self.page.locator("#add-categories").get_by_role("button",name="Legs",exact=True).click()
        choice = self.page.get_by_role("button",name="Select Leg Extension",exact=True)
        choice.click()
        expect(choice).to_have_attribute("aria-pressed","true")
        expect(self.page.locator("#selected li")).to_have_count(0)
        self.assertEqual(self.snapshot(),before)
        self.page.locator("#add-confirm").click()
        expect(self.page.locator("#exercise-title")).to_have_text("Leg Extension")
        expect(self.page.locator("#selected li")).to_have_count(0)
        for i,value in enumerate(("3","12","17,5")):
            self.page.locator("#metrics input").nth(i).fill(value)
        self.confirm_exercise()
        expect(self.page.locator("#selected .card-copy")).to_have_text("Leg Extension3 × 12 · 17,5 kg")
        self.assertEqual(self.snapshot(),before)
        self.page.locator("#save").click()
        expect(self.page.locator("#history")).to_be_visible()
        expect(self.page.locator("#sessions details[open] li")).to_contain_text("3 × 12 · 17,5 kg")
        self.assertEqual(self.snapshot()["data"]["workouts"][0]["exercises"],
                         [{"exerciseId":"leg-extension","sets":3,"reps":12,"weightKg":"17.5"}])
        self.page.reload()
        self.menu("history")
        self.page.locator("#sessions summary").click()
        self.page.get_by_role("button",name="Edit workout",exact=True).click()
        expect(self.page.locator("#selected")).to_contain_text("Leg Extension")
        expect(self.page.locator("#selected")).to_contain_text("3 × 12 · 17,5 kg")

    def test_mobile_picker_guide_preserves_selection_mode_and_search(self):
        for width in (320, 360, 390):
            with self.subTest(width=width):
                self.open(width)
                self.seed({"workouts": [], "customExercises": [], "pinnedIds": ["leg-press"]})
                before = self.snapshot()
                self.page.locator("#add-exercise").tap()
                picker = self.page.locator("#add")
                guide = picker.get_by_role("button", name="Guide for Leg Press", exact=True)
                select = picker.get_by_role("button", name="Select Leg Press", exact=True)
                confirm = self.page.locator("#add-confirm")
                dialog = self.page.locator("#guide")

                guide.tap()
                expect(dialog.locator("h2")).to_have_text("Leg Press")
                self.page.wait_for_function("""() => {
                    const images = document.querySelectorAll('#guide img');
                    return images.length === 2 && [...images].every(image => image.naturalWidth === 512);
                }""")
                self.page.locator("#guide-close").tap()
                expect(dialog).to_be_hidden()
                expect(guide).to_be_focused()
                expect(confirm).to_be_disabled()
                expect(select).to_have_attribute("aria-pressed", "false")
                expect(self.page.locator("#add-favorites")).to_have_attribute("aria-pressed", "true")

                self.page.locator("#add-all").tap()
                self.page.locator("#search").fill("Leg")
                self.screenshot("picker-guide-search", width)
                select.locator(".radio-mark").tap()
                expect(dialog).to_be_hidden()
                expect(select).to_have_attribute("aria-pressed", "true")
                expect(confirm).to_be_enabled()

                external = picker.get_by_role("button", name="Guide for Leg Extension", exact=True)
                other = picker.get_by_role("button", name="Select Leg Extension", exact=True)
                requests = []
                self.context.route("https://exercise-dataset.com/**",
                                   lambda route: (requests.append(route.request.url), route.fulfill(body="Exercise guide")))
                self.context.set_offline(True)
                self.page.wait_for_function("!navigator.onLine")
                external.tap()
                expect(dialog.locator("#guide-content")).to_contain_text("Offline. Connect to open the guide")
                expect(dialog.locator("img, a")).to_have_count(0)
                self.page.go_back()
                expect(external).to_be_focused()
                self.page.go_forward()
                expect(dialog.locator("h2")).to_have_text("Leg Extension")
                self.context.set_offline(False)
                link = dialog.get_by_role("link", name="Open guide on exercise-dataset.com")
                target = "https://exercise-dataset.com/exercise/leg-extension/"
                expect(link).to_have_attribute("href", target)
                self.assertEqual(requests, [])
                with self.context.expect_page() as popup:
                    link.tap()
                popup.value.wait_for_load_state()
                self.assertEqual(requests, [target])
                popup.value.close()
                self.page.keyboard.press("Escape")
                expect(external).to_be_focused()
                expect(self.page.locator("#search")).to_have_value("Leg")
                expect(self.page.locator("#add-all")).to_have_attribute("aria-pressed", "true")
                expect(other).to_have_attribute("aria-pressed", "false")
                expect(select).to_have_attribute("aria-pressed", "true")
                expect(self.page.locator("#selected li")).to_have_count(0)
                self.assertEqual(self.snapshot(), before)
                confirm.tap()
                expect(self.page.locator("#exercise-title")).to_have_text("Leg Press")
                self.context.close()

    def test_picker_categories_global_partial_search_cancel_and_duplicates(self):
        self.open(360)
        self.seed({"workouts":[],"pinnedIds":["leg-press"],
                   "customExercises":[{"id":"custom-00000000-0000-4000-8000-000000000001",
                                        "name":"Synthetic category exercise","categoryId":"legs"}]})
        before=self.snapshot()
        self.add_leg_press().locator("input").nth(2).fill("22,5")
        self.confirm_exercise()
        self.page.locator("#note-details summary").click()
        self.page.locator("#notes").fill("Synthetic retained draft")
        self.page.locator("#add-exercise").click()
        expect(self.page.get_by_role("button",name="Select Leg Press (already added)",exact=True)).to_be_disabled()
        self.page.locator("#add-all").click()
        categories = self.page.locator("#add-categories")
        expect(categories.locator("button")).to_have_text(["Legs","Glutes","Back","Chest","Shoulders","Arms","Abs","Cardio"])
        for category,name in [("Legs","Synthetic category exercise"),("Glutes","Frog Pumps"),("Back","Lat Pulldown"),
                              ("Chest","Pec Deck"),("Shoulders","Dumbbell Shoulder Press"),
                              ("Arms","Hammer Curl"),("Abs","Dead Bug"),("Cardio","Treadmill")]:
            chip=categories.get_by_role("button",name=category,exact=True)
            chip.click()
            expect(chip).to_have_attribute("aria-pressed","true")
            expect(self.page.get_by_role("button",name="Select "+name,exact=True)).to_be_visible()
            if category != "Legs":
                expect(self.page.get_by_role("button",name="Select Synthetic category exercise",exact=True)).to_have_count(0)
        self.page.get_by_role("button",name="Select Treadmill",exact=True).click()
        categories.get_by_role("button",name="Legs",exact=True).click()
        expect(self.page.locator("#add-confirm")).to_be_disabled()
        expect(self.page.get_by_role("button",name="Select Leg Press (already added)",exact=True)).to_be_disabled()
        self.page.locator("#search").fill("pulld")
        expect(self.page.get_by_role("button",name="Select Lat Pulldown",exact=True)).to_be_visible()
        expect(categories).to_be_hidden()
        self.page.locator("#add-favorites").click()
        expect(self.page.get_by_role("button",name="Select Lat Pulldown",exact=True)).to_be_visible()
        self.page.locator("#search").fill("")
        expect(self.page.locator("#choices li")).to_have_count(1)
        self.page.locator("#add-all").click()
        self.page.get_by_role("button",name="Select Leg Extension",exact=True).click()
        self.page.locator("#add-confirm").click()
        self.page.locator("#metrics input").nth(2).fill("99")
        self.page.locator("#cancel-exercise").click()
        expect(self.page.locator("#add-all")).to_have_attribute("aria-pressed","true")
        self.page.locator("#add-confirm").click()
        expect(self.page.locator("#metrics input").nth(2)).to_have_value("")
        self.page.once("dialog",lambda d:d.accept())
        self.page.go_back()
        expect(self.page.locator("#add")).to_be_visible()
        self.page.go_back()
        expect(self.page.locator("#workout")).to_be_visible()
        expect(self.page.locator("#selected li")).to_have_count(1)
        expect(self.page.locator("#selected")).to_contain_text("22,5 kg")
        expect(self.page.locator("#notes")).to_have_value("Synthetic retained draft")
        self.assertEqual(self.snapshot(),before)
        self.page.locator("#add-exercise").click()
        expect(self.page.locator("#add-favorites")).to_have_attribute("aria-pressed","true")
        expect(self.page.locator("#add-confirm")).to_be_disabled()

    def test_add_custom_from_add_screen_requires_explicit_confirmation(self):
        self.open()
        self.page.locator("#add-exercise").click()
        expect(self.page.locator("#add #custom")).to_be_visible()
        expect(self.page.locator("#custom-form")).to_have_count(1)
        self.page.locator("#custom summary").click()
        form=self.page.locator("#custom-form")
        form.locator('input[name="exerciseName"]').fill("Synthetic new custom")
        form.locator('select[name="category"]').select_option("legs")
        form.locator("button[type=submit]").click()
        expect(self.page.locator("#search")).to_have_value("Synthetic new custom")
        expect(self.page.locator("#custom")).not_to_have_attribute("open","")
        expect(self.page.locator("#add-confirm")).to_be_disabled()
        expect(self.page.locator("#selected li")).to_have_count(0)
        snapshot=self.snapshot()
        self.assertEqual(snapshot["data"]["workouts"],[])
        self.assertEqual(len(snapshot["data"]["customExercises"]),1)
        custom=snapshot["data"]["customExercises"][0]
        self.page.get_by_role("button",name="Select Synthetic new custom",exact=True).click()
        expect(self.page.locator("#selected li")).to_have_count(0)
        self.page.locator("#add-confirm").click()
        expect(self.page.locator("#exercise-title")).to_have_text("Synthetic new custom")
        self.confirm_exercise()
        expect(self.page.locator("#selected .card-copy")).to_have_text("Synthetic new custom")
        self.assertEqual(self.snapshot(),snapshot)
        self.menu("catalog")
        expect(self.page.locator("#catalog #custom")).to_be_visible()
        expect(self.page.locator("#custom-form")).to_have_count(1)
        expect(self.page.get_by_role("button",name="Pin Synthetic new custom",exact=True)).to_be_visible()
        self.page.locator("#nav-back").click()
        self.page.locator("#save").click()
        expect(self.page.locator("#history")).to_be_visible()
        self.assertEqual(self.snapshot()["data"]["workouts"][0]["exercises"],
                         [{"exerciseId":custom["id"],"sets":None,"reps":None,"weightKg":None}])

    def deletion_fixture(self):
        return {"workouts":[
            {"date":"2030-01-20","durationMinutes":60,"notes":"Synthetic historical note.\nSecond line.  Two spaces.",
             "exercises":[{"exerciseId":"leg-press","sets":3,"reps":12,"weightKg":"100"}]},
            {"date":"2030-01-19","durationMinutes":None,"notes":"",
             "exercises":[{"exerciseId":"dead-bug","sets":None,"reps":None,"weightKg":None}]}],
            "customExercises":[{"id":"custom-00000000-0000-4000-8000-000000000001","name":"Synthetic retained custom","categoryId":"legs"}],
            "pinnedIds":["leg-press","custom-00000000-0000-4000-8000-000000000001"]}

    def open_delete_target(self):
        self.seed(self.deletion_fixture())
        expect(self.page.locator("#delete-workout")).to_be_hidden()
        self.menu("history")
        expect(self.page.locator("#history button").filter(has_text="Delete workout")).to_have_count(0)
        session=self.page.locator("#sessions .session").first
        session.locator("summary").click()
        session.get_by_role("button",name="Edit workout",exact=True).click()
        expect(self.page.locator("#workout")).to_be_visible()
        self.selected_date("2030-01-20")
        expect(self.page.locator("#save")).to_have_text("Save changes")
        expect(self.page.locator("#delete-workout")).to_be_visible()

    def test_history_notes_are_separate_and_duration_is_preserved(self):
        self.open()
        data=self.deletion_fixture()
        self.seed(data)
        self.menu("history")
        sessions=self.page.locator("#sessions .session")
        expect(sessions).to_have_count(2)
        sessions.first.locator("summary").click()
        notes=sessions.first.locator(".history-notes")
        expect(notes.locator("h3")).to_have_text("Notes")
        self.assertEqual(notes.locator("p").text_content(),data["workouts"][0]["notes"])
        self.assertEqual(notes.locator("p").evaluate("node => getComputedStyle(node).whiteSpace"),"pre-wrap")
        self.assertTrue(notes.evaluate("node => node.previousElementSibling.tagName === 'UL'"))
        expect(sessions.first.locator("summary")).to_contain_text("60 min")
        expect(sessions.first.locator("li")).to_have_count(1)
        sessions.nth(1).locator("summary").click()
        expect(sessions.nth(1).locator(".history-notes")).to_have_count(0)
        expect(self.page.locator("#history button").filter(has_text="Delete workout")).to_have_count(0)
        self.assertEqual(self.snapshot()["data"],data)

    def test_delete_requires_confirmation_cancels_and_deletes_only_selected_saved_workout(self):
        self.open()
        self.open_delete_target()
        before=self.snapshot()
        self.page.get_by_role("button",name="Edit Leg Press",exact=True).click()
        expect(self.page.locator("#delete-workout")).to_be_hidden()
        self.page.locator("#cancel-exercise").click()
        expect(self.page.locator("#delete-workout")).to_be_visible()
        self.page.locator("#note-details summary").click()
        self.page.locator("#notes").fill("Unsaved synthetic note")
        self.page.locator("#delete-workout").click()
        expect(self.page.locator("#confirm-title")).to_have_text("Delete workout?")
        expected_date=self.page.evaluate("async () => (await import('./model.mjs')).displayDate('2030-01-20')")
        expect(self.page.locator("#confirm-message")).to_contain_text(expected_date)
        expect(self.page.locator("#confirm-message")).to_contain_text("Permanently")
        expect(self.page.locator("#confirm-message")).to_contain_text("Unsaved changes")
        expect(self.page.locator("#confirm-yes")).to_have_text("Delete workout")
        self.page.locator("#confirm button[value=cancel]").click()
        expect(self.page.locator("#confirm")).to_be_hidden()
        self.assertEqual(self.snapshot(),before)
        expect(self.page.locator("#notes")).to_have_value("Unsaved synthetic note")
        self.page.locator("#delete-workout").click()
        expect(self.page.locator("#confirm")).to_be_visible()
        self.page.locator("#confirm-yes").click()
        expect(self.page.locator("#history")).to_be_visible()
        expect(self.page.locator("#message")).to_have_text("Workout deleted.")
        after=self.snapshot()
        self.assertEqual(after["revision"],before["revision"]+1)
        self.assertEqual(after["data"],{**before["data"],"workouts":[before["data"]["workouts"][1]]})
        expect(self.page.locator("#sessions .session")).to_have_count(1)
        self.back_from_history()
        expect(self.page.locator("#delete-workout")).to_be_hidden()
        expect(self.page.locator("#save")).to_have_text("Save workout")

    def test_delete_aborted_indexeddb_transaction_keeps_record_and_draft(self):
        self.open()
        self.open_delete_target()
        before=self.snapshot()
        self.page.locator("#note-details summary").click()
        self.page.locator("#notes").fill("Synthetic draft retained after failed delete")
        # Abort a real IndexedDB readwrite transaction after its put is queued.
        # The test uses only this isolated browser's synthetic fixture.
        self.page.evaluate("""() => {
            const original = IDBObjectStore.prototype.put;
            window.deleteAbortCount = 0;
            IDBObjectStore.prototype.put = function(value, key) {
                const request = original.call(this, value, key);
                if (key === 'snapshot' && value.data.workouts.length === 1) {
                    window.deleteAbortCount++;
                    this.transaction.abort();
                }
                return request;
            };
            window.restoreTestPut = () => { IDBObjectStore.prototype.put = original; };
        }""")
        try:
            self.page.locator("#delete-workout").click()
            self.page.locator("#confirm-yes").click()
            expect(self.page.locator("#message")).to_contain_text("Your existing saved data is unchanged.")
            expect(self.page.locator("#workout")).to_be_visible()
            expect(self.page.locator("#notes")).to_have_value("Synthetic draft retained after failed delete")
            expect(self.page.locator("#delete-workout")).to_be_visible()
            expect(self.page.locator("#delete-workout")).to_be_focused()
            self.assertEqual(self.page.evaluate("window.deleteAbortCount"),1)
            self.assertEqual(self.snapshot(),before)
        finally:
            self.page.evaluate("() => { window.restoreTestPut(); }")

    def test_delete_conflict_after_opening_confirmation_keeps_newer_data(self):
        self.open()
        self.open_delete_target()
        before=self.snapshot()
        self.page.locator("#delete-workout").click()
        expect(self.page.locator("#confirm")).to_be_visible()
        other=self.context.new_page()
        other.goto(self.url)
        expect(other.locator("#main")).not_to_have_attribute("inert","")
        other.locator("#menu-toggle").click()
        other.locator('#menu [data-page="catalog"]').click()
        other.get_by_role("button",name="Pin Leg Extension",exact=True).click()
        expect(other.get_by_role("button",name="Unpin Leg Extension",exact=True)).to_be_visible()
        other.close()
        self.page.locator("#confirm-yes").click()
        expect(self.page.locator("#message")).to_contain_text("Nothing was overwritten.")
        expect(self.page.locator("#workout")).to_be_visible()
        after=self.snapshot()
        self.assertEqual(after["revision"],before["revision"]+1)
        self.assertEqual(after["data"],{**before["data"],"pinnedIds":[*before["data"]["pinnedIds"],"leg-extension"]})
        expect(self.page.locator("#delete-workout")).to_be_visible()


    def test_guide_dialog_mobile_close_focus_and_draft(self):
        for width, action in [(320, "Back"), (360, "Escape"), (390, "Close")]:
            with self.subTest(width=width):
                self.open(width)
                self.add_leg_press().locator("input").first.fill("3")
                self.confirm_exercise()
                self.menu("catalog")
                self.catalog_category("Shoulders")
                opener = self.page.get_by_role("button", name="Guide for Dumbbell Shoulder Press")
                opener.scroll_into_view_if_needed()
                scroll = self.page.evaluate("window.scrollY")
                before = self.snapshot()
                opener.click()
                dialog = self.page.locator("#guide")
                expect(dialog).to_be_visible()
                expect(dialog.locator("h2")).to_have_text("Dumbbell Shoulder Press")
                expect(dialog.locator("figure")).to_have_count(2)
                self.page.wait_for_function("[...document.querySelectorAll('#guide img')].every(i => i.naturalWidth === 512 && i.naturalHeight === 512)")
                self.assertIn("backrest", dialog.locator("figcaption").first.inner_text())
                self.screenshot("guide-seated", width)
                if action == "Back":
                    self.page.go_back()
                elif action == "Escape":
                    self.page.keyboard.press("Escape")
                else:
                    dialog.get_by_role("button", name="Close").click()
                expect(dialog).to_be_hidden()
                expect(opener).to_be_focused()
                self.assertEqual(self.page.evaluate("window.scrollY"), scroll)
                self.assertEqual(self.snapshot(), before)
                self.page.locator("#nav-back").click()
                expect(self.page.locator("#selected")).to_contain_text("3 sets")
                self.context.close()

    def test_all_offline_pairs_and_external_hip_thrust_after_cold_start(self):
        self.open()
        data = self.custom_fixture()
        data["customExercises"][0]["reference"] = {"kind":"external", "url":"https://www.muscleandstrength.com/exercises/bodyweight-hip-thrust"}
        data["customExercises"][2]["reference"] = {"kind":"offline", "guideId":"plate-loaded-glute-drive"}
        self.seed(data)
        self.page.evaluate("navigator.serviceWorker.ready.then(() => true)")
        self.page.close()
        self.page = self.context.new_page()
        self.context.set_offline(True)
        self.page.goto(self.url)
        # Reapply offline after navigation so the new renderer reports it.
        self.context.set_offline(False)
        self.context.set_offline(True)
        self.page.wait_for_function("!navigator.onLine")
        self.menu("catalog")
        for name in ["Dumbbell Shoulder Press", "Reverse Pec Deck", "Cable Triceps Pushdown", "Glute Bridge Machine",
                     "Hammer Curl", "Leg Press", "Pec Deck"]:
            self.page.locator("#catalog-search").fill(name)
            self.page.get_by_role("button", name="Guide for " + name, exact=True).click()
            self.page.wait_for_function("""() => {
                const imgs = [...document.querySelectorAll('#guide img')];
                return imgs.length === 2 && imgs.every(img => img.naturalWidth === 512 && img.naturalHeight === 512);
            }""")
            credit = self.page.locator("#guide").get_by_role("link", name="Exercise data by RepDB (repdb.co)")
            expect(credit).to_be_visible()
            expect(credit).to_have_attribute("href", "https://repdb.co")
            self.page.locator("#guide-close").click()
            expect(self.page.locator("#guide")).to_be_hidden()
        self.page.locator("#catalog-search").fill("Hip Thrust")
        self.page.get_by_role("button", name="Guide for Hip Thrust").click()
        expect(self.page.locator("#guide-content")).to_contain_text("Offline.")
        expect(self.page.locator("#guide-content img, #guide-content a")).to_have_count(0)
        requests = []
        self.context.route("https://www.muscleandstrength.com/**",
                           lambda route: (requests.append(route.request.url), route.fulfill(body="Synthetic external page")))
        self.context.set_offline(False)
        link = self.page.locator("#guide-content a")
        expect(link).to_have_text("Open guide on www.muscleandstrength.com")
        self.assertEqual(requests, [])
        with self.context.expect_page() as popup:
            link.click()
        popup.value.wait_for_load_state()
        self.assertEqual(requests, [data["customExercises"][0]["reference"]["url"]])
        self.assertEqual(self.snapshot()["data"], data)

    def test_custom_reference_v2_restore_validation_and_original_v8_refusal(self):
        self.open()
        data = self.custom_fixture()
        self.seed(data)
        self.assertEqual(self.snapshot()["schemaVersion"], 1)
        self.menu("catalog")
        for name, value in [("Hip Thrust","hip-link"), ("Glute Bridge Machine","offline:plate-loaded-glute-drive")]:
            panel = self.open_custom_management(name)
            panel.get_by_label("Reference", exact=True).select_option(value)
            panel.get_by_role("button", name="Save reference").click()
            expect(self.page.get_by_role("button", name="Guide for " + name, exact=True)).to_be_visible()
        saved = self.snapshot()
        self.assertEqual(saved["schemaVersion"], 2)
        self.assertEqual(saved["data"]["workouts"], data["workouts"])
        self.assertEqual(saved["data"]["pinnedIds"], data["pinnedIds"])
        self.assertEqual([{k:v for k,v in ex.items() if k != "reference"} for ex in saved["data"]["customExercises"]],
                         data["customExercises"])
        self.page.locator("#nav-back").click()
        self.menu("backup")
        with self.page.expect_download() as download:
            self.page.locator("#export").click()
        backup = json.loads(download.value.path().read_bytes())
        self.assertEqual(backup["schemaVersion"], 2)
        self.assertEqual(backup["data"], saved["data"])
        def restore(payload):
            self.page.locator("#restore-file").set_input_files({
                "name":"synthetic.json","mimeType":"application/json","buffer":json.dumps(payload).encode()})
        bad = json.loads(json.dumps(backup))
        bad["data"]["customExercises"][0]["reference"]["url"] = "https://user:pass@example.test/"
        restore(bad)
        expect(self.page.locator("#backup-error")).to_contain_text("Invalid exercise reference")
        self.assertEqual(self.snapshot(), saved)
        restore(backup)
        self.page.locator("#confirm button[value=cancel]").click()
        self.assertEqual(self.snapshot(), saved)
        restore(backup)
        self.page.locator("#confirm-yes").click()
        expect(self.page.locator("#history")).to_be_visible()
        restored = self.snapshot()
        self.assertEqual(restored["data"], saved["data"])
        # Import BOTH original v8 modules from the same origin. Exercise the
        # exact old JSON decoder and IDB read/write paths against this database.
        baseline = "96afa60e7f3009d4f9573c971b3900eda3f77d18"
        Handler.legacy_files = {"original/" + name:subprocess.check_output(
            ["git","show",baseline+":"+name], cwd=ROOT) for name in ["model.mjs","storage.mjs"]}
        self.addCleanup(setattr, Handler, "legacy_files", None)
        results = self.page.evaluate("""async ({backup, rev}) => {
            const m = await import('./original/model.mjs');
            const s = await import('./original/storage.mjs');
            const db = await s.openDb();
            try {
                const attempts = await Promise.allSettled([
                    Promise.resolve().then(() => m.decodeBackup(JSON.stringify(backup))),
                    s.readSnapshot(db), s.writeSnapshot(db, rev, m.emptyData())]);
                return [db.version, ...attempts.map(item => item.reason?.message)];
            } finally { db.close(); }
        }""", {"backup":backup, "rev":restored["revision"]})
        self.assertEqual(results, [1, "This is not a supported Moj fitness backup.",
                                  "Saved data has an unsupported format.", "Saved data has an unsupported format."])
        self.assertEqual(self.snapshot(), restored)
        self.back_from_history()
        self.menu("catalog")
        for name in ["Hip Thrust", "Glute Bridge Machine"]:
            panel = self.open_custom_management(name)
            panel.get_by_label("Reference", exact=True).select_option("")
            panel.get_by_role("button", name="Save reference").click()
            expect(self.page.get_by_role("button", name="Guide for " + name, exact=True)).to_have_count(0)
        self.assertEqual(self.snapshot()["data"], data)
        self.page.locator("#nav-back").click()
        self.menu("backup")
        with self.page.expect_download() as download:
            self.page.locator("#export").click()
        self.assertEqual(json.loads(download.value.path().read_bytes())["schemaVersion"], 2)

    def test_unknown_reference_and_failed_or_stale_reference_save(self):
        self.open()
        data = self.custom_fixture()
        data["customExercises"][0]["reference"] = {"kind":"offline", "guideId":"future-guide"}
        self.seed(data)
        before = self.snapshot()
        self.menu("catalog")
        self.page.get_by_role("button", name="Guide for Hip Thrust").click()
        expect(self.page.locator("#guide-content")).to_contain_text("unavailable")
        self.page.locator("#guide-close").click()
        panel = self.open_custom_management("Hip Thrust")
        select = panel.get_by_label("Reference", exact=True)
        expect(select).to_have_value("unavailable")
        select.select_option("external")
        url = panel.get_by_label("HTTPS link", exact=True)
        url.fill("https://example.test/movement")
        self.page.evaluate("""() => {
            const original = IDBObjectStore.prototype.put;
            IDBObjectStore.prototype.put = function(...args) {
                this.transaction.abort();
                IDBObjectStore.prototype.put = original;
            };
        }""")
        save = panel.get_by_role("button", name="Save reference")
        save.click()
        expect(self.page.locator("#message")).to_contain_text("existing saved data is unchanged")
        self.assertEqual(self.snapshot(), before)
        expect(url).to_have_value("https://example.test/movement")
        other = self.context.new_page()
        other.goto(self.url)
        other.locator("#menu-toggle").click()
        other.locator('#menu [data-page="catalog"]').click()
        other.get_by_role("button", name="Pin Leg Extension", exact=True).click()
        expect(other.get_by_role("button", name="Unpin Leg Extension")).to_be_visible()
        newer = self.snapshot()
        save.click()
        expect(self.page.locator("#message")).to_contain_text("another tab")
        expect(url).to_have_value("https://example.test/movement")
        self.assertEqual(self.snapshot(), newer)

    def test_v8_update_with_missing_image_then_retry_keeps_old_draft(self):
        baseline = "96afa60e7f3009d4f9573c971b3900eda3f77d18"
        names = ["index.html","styles.css","app.mjs","model.mjs","storage.mjs","sw.js","manifest.webmanifest"]
        Handler.legacy_files = {name:subprocess.check_output(["git","show",baseline+":"+name], cwd=ROOT) for name in names}
        self.addCleanup(setattr, Handler, "legacy_files", None)
        self.addCleanup(setattr, Handler, "failed_path", None)
        self.open()
        self.page.evaluate("navigator.serviceWorker.ready.then(() => true)")
        self.page.reload()
        self.page.wait_for_function("!!navigator.serviceWorker.controller")
        self.add_leg_press().locator("input").first.fill("3")
        self.confirm_exercise()
        Handler.legacy_files = None
        Handler.failed_path = "guides/repdb/seated-db-press-peak.webp"
        state = self.page.evaluate("""async () => {
            const r = await navigator.serviceWorker.getRegistration();
            const failure = new Promise(resolve => r.addEventListener('updatefound', () => {
                const w = r.installing;
                w.addEventListener('statechange', () => {
                    if (w.state === 'redundant' || w.state === 'installed') resolve(w.state);
                });
            }, {once:true}));
            await r.update();
            return failure;
        }""")
        self.assertEqual(state, "redundant")
        self.assertIn("moj-fitness-shell-v8", self.page.evaluate("caches.keys()"))
        expect(self.page.locator("#selected")).to_contain_text("3 sets")
        Handler.failed_path = None
        self.page.evaluate("navigator.serviceWorker.getRegistration().then(r=>r.update()).then(()=>true)")
        self.page.wait_for_function("navigator.serviceWorker.getRegistration().then(r=>!!r.waiting)")
        expect(self.page.locator("#selected")).to_contain_text("3 sets")
        self.page.locator("#save").click()
        expect(self.page.locator("#history")).to_be_visible()
        saved = self.snapshot()
        self.page.close()
        self.page = self.context.new_page()
        self.wait_for_cache_removal("moj-fitness-shell-v8")
        self.context.set_offline(True)
        self.page.goto(self.url)
        self.assertEqual(self.snapshot(), saved)
        self.menu("catalog")
        self.page.get_by_role("button", name="Guide for Leg Press").click()
        self.page.wait_for_function("document.querySelector('#guide img')?.naturalWidth === 512")


    def test_external_catalog_links_after_upgrade_from_production(self):
        baseline = "fbc09f0b74b5b3a679396d321f316d6da672d941"
        # The old worker installs against its original app code and shared illustrations.
        Handler.legacy_files = {name:subprocess.check_output(
            ["git", "show", baseline + ":" + name], cwd=ROOT)
            for name in ["app.mjs", "styles.css", "guides.mjs", "sw.js"]}
        self.addCleanup(setattr, Handler, "legacy_files", None)
        self.open(320)
        data = self.custom_fixture()
        data["customExercises"][0]["reference"] = {
            "kind":"external", "url":"https://www.muscleandstrength.com/exercises/bodyweight-hip-thrust"}
        self.seed(data)
        self.page.evaluate("navigator.serviceWorker.ready.then(() => true)")
        self.page.reload()
        self.page.wait_for_function("!!navigator.serviceWorker.controller")
        saved = self.snapshot()
        self.assertEqual(saved["schemaVersion"], 2)
        self.menu("catalog")
        self.catalog_category("Legs")
        opener = self.page.get_by_role("button", name="Guide for Calf Raise", exact=True)
        expect(opener).to_have_count(0)
        expect(self.page.get_by_role("button", name="Guide for Leg Press", exact=True)).to_be_visible()

        Handler.legacy_files = None
        self.page.evaluate("navigator.serviceWorker.getRegistration().then(r => r.update()).then(() => true)")
        self.page.wait_for_function("navigator.serviceWorker.getRegistration().then(r => !!r.waiting)")
        expect(opener).to_have_count(0)
        self.assertEqual(self.snapshot(), saved)
        self.page.close()
        self.page = self.context.new_page()
        self.page.on("pageerror", lambda error: self.errors.append(str(error)))
        self.wait_for_cache_removal("moj-fitness-shell-v8-guide")
        self.context.set_offline(True)
        self.page.goto(self.url + "?after-upgrade=1")
        # Reapply offline after navigation so the new renderer reports it.
        self.context.set_offline(False)
        self.context.set_offline(True)
        self.page.wait_for_function("!navigator.onLine")
        self.assertEqual(self.snapshot(), saved)
        self.menu("catalog")
        self.catalog_category("Legs")
        self.page.get_by_role("button", name="Guide for Calf Raise", exact=True).click()
        content = self.page.locator("#guide-content")
        expect(content).to_contain_text("Offline. Connect to open the guide on exercise-dataset.com.")
        expect(content.locator("a, img")).to_have_count(0)
        self.screenshot("guide-external-offline", 320)

        requests = []
        self.context.route("https://exercise-dataset.com/**",
                           lambda route: (requests.append(route.request.url), route.fulfill(body="Synthetic guide page")))
        self.context.set_offline(False)
        link = content.get_by_role("link", name="Open guide on exercise-dataset.com")
        target = "https://exercise-dataset.com/exercise/bodyweight-calf-raise/"
        expect(link).to_have_attribute("href", target)
        expect(content.locator("img")).to_have_count(0)
        self.assertEqual(requests, [])
        with self.context.expect_page() as popup:
            link.click()
        popup.value.wait_for_load_state()
        self.assertEqual(requests, [target])
        self.assertEqual(self.snapshot(), saved)


if __name__ == "__main__":
    unittest.main(verbosity=2)
