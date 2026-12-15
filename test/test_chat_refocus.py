"""The window chat's refocus() (mods/chat/main.js) never takes the keyboard from a text selection (SHEP-192, GitHub #916):
a drag over the messages selects them, and the message box taking focus a moment later made Ctrl+C copy nothing.
The method is run as it is written in main.js, in node, with the window's helpers stubbed: the box's focus is
recorded, the timers run at once."""
import home_guard  # noqa: F401  (first: every test on a throwaway home, never the real one)
import json
import os
import re
import shutil
import subprocess
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MAIN = os.path.join(ROOT, "mods", "chat", "main.js")

# The method as written: from `  refocus(` to the line before `  render(cx) {`.
SRC = open(MAIN, encoding="utf-8").read()
MATCH = re.search(r"\n  refocus\(paneFocused, showsBox, cx\) \{\n.*?\n  \}\n", SRC, re.S)

HARNESS = r"""
const shared = () => null, dialogHolds = () => false, keysElsewhere = () => false, liveHolder = (h) => h;
const KEY_HOLDER = "keyboard.holder";
const obj = { %(method)s };
const input = %(input)s;
const focusCalls = [], findCalls = [];
const timers = [];
const self = Object.assign({ box: { focus: () => focusCalls.push(1) }, findBox:{focus:()=>findCalls.push(1)}, wasFocused: false, hadBox: false,
  focused: false, call: null, press: null, refocusAt: 0, areaKey: () => "pane" }, input.self);
const ask = { id: "synthetic", words: {kind: "permission"} };
let cardFocused = Boolean(input.self.cardFocused);
self.cards = {keyed: ask, focus: {is_focused: () => cardFocused}};
self.asks = input.self.cardRemoved ? [] : [ask];
const question = {id:"question",words:{kind:"questions"}};
let questionFocused = Boolean(input.self.questionFocused);
self.codexCard = () => input.self.questionRemoved ? null : question;
self.codexCards = {hasFocus: current => questionFocused && current(question)};
const asyncQuestion = {id:"async-question",words:{kind:"questions"}};
self.asyncAsks = input.self.asyncQuestionRemoved ? [] : [asyncQuestion];
self.asyncQuestionCurrent = () => !input.self.asyncQuestionClosed;
self.asyncCards = {hasFocus: current => Boolean(input.self.asyncQuestionFocused) && current(asyncQuestion)};
const cx = { timer: { after: (ms, fn) => timers.push([ms, fn]) } };
obj.refocus.call(self, input.paneFocused, input.showsBox, cx);
if (input.self.focusCardAfterScheduling) cardFocused = true;
if (input.self.focusQuestionAfterScheduling) questionFocused = true;
for (const [, fn] of timers) fn();
console.log(JSON.stringify({ focus: focusCalls.length, find: findCalls.length }));
"""


def run(self_state, paneFocused=True, showsBox=True, field="focus"):
    method = MATCH.group(0).strip()
    inp = {"self": self_state, "paneFocused": paneFocused, "showsBox": showsBox}
    script = HARNESS % {"method": method, "input": json.dumps(inp)}
    with tempfile.TemporaryDirectory() as d:
        path = os.path.join(d, "refocus.mjs")
        with open(path, "w") as f:
            f.write(script)
        out = subprocess.run(["node", path], capture_output=True, text=True, check=True).stdout
    return json.loads(out)[field]


class RefocusKeepsSelection(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if MATCH is None or shutil.which("node") is None:
            raise unittest.SkipTest("main.js refocus() not found or no node")

    def test_pane_focused_by_a_click_takes_the_box_when_nothing_is_dragged(self):
        # Opening or clicking the pane puts the keyboard in the box (the behaviour kept).
        self.assertEqual(run({"pressMoved": False, "press": {"at": 0}}), 2)

    def test_a_drag_that_selects_text_keeps_the_keyboard_off_the_box(self):
        # The repro: the pane gets focus from the press of a drag; the box's timers (0 and 600 ms) must not steal it.
        self.assertEqual(run({"pressMoved": True, "press": {"at": 0}}), 0)

    def test_a_selection_is_not_taken_by_a_later_render_either(self):
        # Pane focused, box blurred, press more than 1.5 s old: the other branch refocuses; not over a selection.
        state = {"wasFocused": True, "hadBox": True, "focused": False, "pressMoved": True, "press": {"at": 0}}
        self.assertEqual(run(state), 0)

    def test_without_a_selection_that_later_render_refocuses_the_box(self):
        state = {"wasFocused": True, "hadBox": True, "focused": False, "pressMoved": False, "press": {"at": 0}}
        self.assertEqual(run(state), 1)

    def test_active_find_keeps_composer_refocus_from_stealing_its_keyboard(self):
        state = {"finding": True, "wasFocused": True, "hadBox": True, "focused": False, "pressMoved": False, "press": {"at": 0}}
        self.assertEqual(run(state), 0)
        self.assertEqual(run(state, field="find"), 0)
        self.assertEqual(run({**state, "wasFocused": False}, field="find"), 1)
        self.assertEqual(run({**state, "wasFocused": False}), 0)

    def test_delayed_first_focus_timers_leave_permission_card_keyboard_alone(self):
        self.assertEqual(run({"focusCardAfterScheduling": True}), 0)

    def test_periodic_composer_refocus_respects_the_live_permission_sink(self):
        state = {"wasFocused": True, "hadBox": True, "focused": False, "cardFocused": True}
        self.assertEqual(run(state), 0)
        self.assertEqual(run({**state, "cardRemoved": True}), 1)

    def test_question_other_and_keyboard_sink_keep_first_and_periodic_focus(self):
        self.assertEqual(run({"questionFocused": True}), 0)
        self.assertEqual(run({"focusQuestionAfterScheduling": True}), 0)
        periodic = {"wasFocused": True, "hadBox": True, "focused": False, "questionFocused": True}
        self.assertEqual(run(periodic), 0)
        self.assertEqual(run({**periodic, "questionRemoved": True}), 1)
        self.assertEqual(run({"asyncQuestionFocused": True}), 0)
        self.assertEqual(run({"asyncQuestionFocused": True, "asyncQuestionClosed": True}), 2)
        self.assertEqual(run({**periodic, "questionFocused": False, "asyncQuestionFocused": True}), 0)
        self.assertEqual(run({**periodic, "questionFocused": False, "asyncQuestionFocused": True, "asyncQuestionRemoved": True}), 1)


class ChatTracksDrags(unittest.TestCase):
    def test_the_chat_root_notes_a_drag_and_its_release(self):
        self.assertIn("on_mouse_up(\"left\", () => { this.pressing = false; })", SRC)
        self.assertRegex(SRC, r"on_mouse_move\(\(e\) => \{ if \(e\.bounds\) this\.noteArea\(e\.bounds\); this\.noteDrag\(e\.position\); \}\)")
        self.assertIn("this.pressing = true; this.pressMoved = false;", SRC)


if __name__ == "__main__":
    unittest.main()
