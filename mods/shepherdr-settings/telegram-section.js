import { div } from "gpui-kit";
import { h_flex, Input, InputState, v_flex } from "gpui-base";
import { TELEGRAM as W } from "./core/settings.js";
import { localService, localToken } from "./local.js";
import { button, H, RADIUS, segmented, TEXT } from "./ui.js";

async function request(scope, cx, body) {
  const [service, token] = await Promise.all([localService(cx), localToken()]);
  if (!service || !token) throw new Error(W.unavailable);
  const query = scope && !body ? `?space=${encodeURIComponent(scope)}` : "";
  const r = await fetch(`${service.base}/api/telegram${query}`, {
    method: body ? "POST" : "GET",
    headers: {
      authorization: `Bearer ${token}`,
      ...(body ? { "content-type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify({ ...body, ...(scope ? { space: scope } : {}) }) } : {}),
  });
  const response = await r.json().catch(() => null);
  if (!r.ok || !response?.ok) throw new Error(response?.error || W.unavailable);
  return response;
}

// A form belongs to one opening of the Telegram page at one scope.
// A late response never fills the controls of a different space.
export function closeTelegram(view) {
  const previous = view.telegram;
  view.telegram = null;
  if (!previous) return;
  previous.token.set_value("");
  previous.token.release();
  previous.target.release();
  previous.miniUser.release();
}

export function openTelegram(view, cx) {
  closeTelegram(view);
  const s = {
    scope: view.scope,
    target: InputState.new({ placeholder: "Telegram ID" }),
    token: InputState.new({ placeholder: "Bot token" }),
    miniUser: InputState.new({ placeholder: W.miniUserPlaceholder }),
    miniUserMode: view.scope ? "inherit" : "set",
    loaded: null, mode: null, screenshots: null, clearToken: false, busy: true, error: "", saved: false,
  };
  view.telegram = s;
  s.token.set_masked(true);
  s.token.on("change", (_e, cx) => {
    if (view.telegram !== s) return;
    if (s.token.value()) s.clearToken = false;
    cx.notify();
  });
  for (const box of [s.target, s.token, s.miniUser]) box.on("submit", (_e, cx) => {
    if (view.telegram === s) save(view, cx);
  });
  cx.spawn(async (cx) => {
    try {
      const response = await request(s.scope, cx);
      if (view.telegram === s) fill(s, response);
    } catch (e) {
      s.error = e?.message || W.unavailable;
    } finally {
      s.busy = false;
      if (view.telegram === s) cx.notify();
    }
  });
}

function fill(s, response) {
  s.loaded = response;
  s.mode = response.settings.mode;
  s.screenshots = response.settings.screenshots ?? (s.scope ? null : false);
  s.clearToken = false;
  s.token.set_value("");
  s.target.set_value(response.settings.target ?? "");
  s.miniUserMode = s.scope && response.settings.miniUser == null ? "inherit" : "set";
  s.miniUser.set_value(response.settings.miniUser ?? "");
}

function save(view, cx) {
  const s = view.telegram;
  if (!s?.loaded || s.busy) return;
  const token = s.token.value().trim();
  const body = {
    mode: s.mode,
    target: s.target.value().trim() || null,
    screenshots: s.screenshots,
    miniUser: s.miniUserMode === "inherit" ? null : s.miniUser.value().trim(),
    ...(token ? { token } : s.clearToken ? { token: null } : {}),
  };
  s.busy = true;
  s.saved = false;
  s.error = "";
  s.target.blur();
  s.token.blur();
  s.miniUser.blur();
  cx.notify();
  cx.spawn(async (cx) => {
    try {
      const response = await request(s.scope, cx, body);
      if (view.telegram === s) {
        fill(s, response);
        s.saved = true;
      }
    } catch (e) {
      s.error = e?.message || W.unavailable;
    } finally {
      s.busy = false;
      if (view.telegram === s) cx.notify();
    }
  });
}

export function telegramSection(view, t) {
  const s = view.telegram;
  const summary = (text, color = t.muted) => div().text_size(TEXT.label).line_height("17px").text_color(color).child(text);
  const page = v_flex().gap(8).child(view.title(t, W.title)).child(summary(W.about));
  if (!s?.loaded) return page.child(summary(s?.error || W.load, s?.error ? t.blocked : t.muted))
    .when(Boolean(s?.error), (el) => el.child(h_flex().child(button("telegram-retry", W.retry, { onClick: (_e, cx) => openTelegram(view, cx) }))));
  const isSpace = Boolean(s.scope);
  const { settings, effective } = s.loaded;
  const field = (box, display) => div().w_full().h(H.lg).px(9).flex().items_center()
    .rounded(RADIUS.control).border_1().border_color(t.input).bg(t.background)
    .child(s.busy ? summary(display) : Input.new(box).w_full().text_size(TEXT.body).text_color(t.foreground));
  const choose = (key, options) => segmented(`telegram-${key}`, options, s[key],
    (value, _e, cx) => { s[key] = value; s.saved = false; cx.notify(); }, { disabled: s.busy });
  const tokenControl = settings.hasToken ? button("telegram-clear-token",
    s.clearToken ? W.undoToken : W.clearToken, {
      disabled: s.busy, onClick: () => { s.clearToken = !s.clearToken; s.token.set_value(""); s.saved = false; },
    }) : null;
  return page.child(summary(W.status(effective)))
    .child(view.row(t, W.mode, null, choose("mode", W.modes(isSpace))))
    .child(view.row(t, W.target, W.targetHint(isSpace, settings.target ? null : effective.target), null, null, field(s.target, s.target.value())))
    .child(view.row(t, W.token, s.clearToken ? "The saved token will be cleared on Save." : W.tokenHint(isSpace, settings.hasToken, effective.hasToken),
      tokenControl, null, field(s.token, s.token.value() ? "••••" : "")))
    .child(view.row(t, W.miniUser,
      s.miniUserMode === "inherit" ? (settings.miniUser == null ? W.miniUserInherited(effective.miniUser) : W.miniUserMatch) : W.miniUserHint,
      isSpace ? choose("miniUserMode", [["inherit", "Follow Everywhere"], ["set", "Set for this space"]]) : null,
      null, s.miniUserMode === "set" ? field(s.miniUser, s.miniUser.value()) : null))
    .child(view.row(t, W.screenshots, W.screenshotHint(isSpace), choose("screenshots", W.screenshotOptions(isSpace))))
    .child(summary(`${W.setup} ${W.access}`))
    .child(h_flex().gap(10).items_center().child(button("telegram-save", s.busy ? W.saving : W.save,
      { kind: "primary", size: "lg", disabled: s.busy, onClick: (_e, cx) => save(view, cx) }))
      .when(s.saved, (el) => el.child(summary(W.saved))))
    .when(Boolean(s.error), (el) => el.child(summary(s.error, t.blocked)));
}
