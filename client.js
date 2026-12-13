/* Desktop notifications for DeepSeek Harness.
 *
 * The Host half listens to session/event and approval/request, then raises a
 * real Windows toast through PowerShell. This browser half only reports
 * presence and the foreground-notification setting; it does not infer turn
 * completion from the UI. The browser Notification API remains as a fallback
 * for the manual test when the Host route is unavailable.
 */
window.__ModuleLoader__.load({
  id: 'dsh-codex-notify',
  factory(require) {
    const React = require('react');
    const { createElement: h, useEffect, useState } = React;

    const SETTINGS_KEY = 'dsh-notify.settings.v1';
    const DEFAULTS = { notifyWhenFocused: true };
    const COPY = {
      en: {
        appName: 'DeepSeek Harness',
        done: 'Task complete',
        failed: 'Task ended with an error',
        ask: 'Waiting for your confirmation',
        askTool: 'Waiting for your confirmation: {tool}',
        foregroundLabel: 'Notify while DSH is in the foreground',
        foregroundHint: 'Off keeps a Session you are already viewing quiet; background Sessions and a minimized DSH window still notify. On also notifies for the Session you are viewing.',
        on: 'On',
        off: 'Off',
        permission: 'Notification permission',
        permissionGranted: 'granted',
        permissionDenied: 'denied; allow DeepSeek Harness in Windows notification settings',
        permissionDefault: 'not requested yet; the test button will request it',
        permissionUnsupported: 'Web Notification is unavailable',
        test: 'Send test notification',
        testing: 'Sending…',
        testOk: 'Test notification sent',
        testFail: 'Send failed: {reason}',
        testBody: 'This is a test notification. Seeing it means the notification path works.',
      },
      zh: {
        appName: 'DeepSeek Harness',
        done: '任务已完成',
        failed: '任务结束，出现错误',
        ask: '有操作等待你确认',
        askTool: '等待你确认：{tool}',
        foregroundLabel: 'DSH 在前台时也通知',
        foregroundHint: '关闭时，正在查看的会话不弹通知；后台会话、其他会话以及最小化到托盘时仍提醒。开启后，即使你正看着这个会话也会弹。',
        on: '开',
        off: '关',
        permission: '系统通知权限',
        permissionGranted: '已授权',
        permissionDenied: '已拒绝；请在 Windows 通知设置里允许 DeepSeek Harness',
        permissionDefault: '尚未请求；点击测试按钮会请求',
        permissionUnsupported: '当前环境不支持 Web Notification',
        test: '发送测试通知',
        testing: '发送中…',
        testOk: '测试通知已发送',
        testFail: '发送失败：{reason}',
        testBody: '这是一条测试通知。看到它就说明通知链路正常。',
      },
    };

    const timers = new Set();
    const settingsListeners = new Set();
    let settings = loadSettings();
    let presenceReporter = null;

    function localeCopy() {
      let lang = 'en';
      try {
        if (typeof navigator !== 'undefined' && navigator.language) lang = navigator.language;
      } catch (_e) { /* ignore */ }
      return lang.toLowerCase().indexOf('zh') === 0 ? COPY.zh : COPY.en;
    }

    function loadSettings() {
      let raw = null;
      try { raw = localStorage.getItem(SETTINGS_KEY); } catch (_e) { /* ignore */ }
      if (raw) {
        try {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') {
            return { notifyWhenFocused: parsed.notifyWhenFocused === true };
          }
        } catch (_e) { /* ignore */ }
      }
      return { ...DEFAULTS };
    }

    function broadcastSettings() {
      for (const listener of settingsListeners) {
        try { listener(settings); } catch (_e) { /* ignore */ }
      }
    }

    function updateSettings(patch) {
      settings = { ...settings, ...patch };
      try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch (_e) { /* ignore */ }
      broadcastSettings();
      try { if (presenceReporter) presenceReporter(); } catch (_e) { /* ignore */ }
    }

    try {
      window.addEventListener('storage', (event) => {
        if (event.key !== SETTINGS_KEY) return;
        settings = loadSettings();
        broadcastSettings();
      });
    } catch (_e) { /* ignore */ }

    function useNotifySettings() {
      const [value, setValue] = useState(settings);
      useEffect(() => {
        const listener = (next) => setValue(next);
        settingsListeners.add(listener);
        setValue(settings);
        return () => settingsListeners.delete(listener);
      }, []);
      return value;
    }

    function viewedSessionId(sessions) {
      try {
        const list = sessions.list.getSnapshot();
        if (!list || !list.byId) return undefined;
        for (const id of Object.keys(list.byId)) {
          const row = list.byId[id];
          if (row && row.retainedBy && (row.retainedBy.mainView || 0) > 0) return id;
        }
      } catch (_e) { /* ignore */ }
      return undefined;
    }

    function notificationPermission() {
      try {
        if (typeof Notification === 'undefined') return 'unsupported';
        return Notification.permission || 'default';
      } catch (_e) { return 'unsupported'; }
    }

    async function hostToast(title, body, tag) {
      if (typeof fetch !== 'function') return { ok: false, error: 'fetch-unavailable' };
      try {
        const response = await fetch('/dsh-notify/api/toast', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-dsh-notify': '1',
          },
          body: JSON.stringify({ title, body, tag }),
        });
        let payload = null;
        try { payload = await response.json(); } catch (_e) { /* ignore */ }
        if (!response.ok) {
          return { ok: false, error: (payload && payload.error) || 'HTTP ' + response.status };
        }
        if (!payload || payload.ok !== true) {
          return { ok: false, error: (payload && payload.error) || 'host-toast-failed' };
        }
        return { ok: true, channel: payload.channel || 'windows-toast' };
      } catch (error) {
        return { ok: false, error: String(error && error.message ? error.message : error) };
      }
    }

    async function sendPresence(state) {
      if (typeof fetch !== 'function') return;
      try {
        await fetch('/dsh-notify/api/presence', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-dsh-notify': '1',
          },
          body: JSON.stringify(state),
          keepalive: true,
        });
      } catch (_e) { /* the host heartbeat is advisory */ }
    }

    async function webToast(title, body, tag, kind) {
      if (typeof Notification === 'undefined') return { ok: false, error: 'web-notification-unavailable' };

      let permission = notificationPermission();
      if (permission === 'default') {
        try {
          permission = await Notification.requestPermission();
        } catch (error) {
          return { ok: false, error: String(error && error.message ? error.message : error) };
        }
      }
      if (permission !== 'granted') return { ok: false, error: 'permission-' + permission };

      let notification;
      try {
        notification = new Notification(title, {
          body,
          tag: 'dsh-notify:' + tag + ':' + kind,
          silent: false,
          requireInteraction: false,
        });
      } catch (error) {
        return { ok: false, error: String(error && error.message ? error.message : error) };
      }

      notification.onerror = function () {
        try { console.warn('[dsh-notify] browser notification failed'); } catch (_e) { /* ignore */ }
      };
      notification.onclick = function () {
        try { window.focus(); } catch (_e) { /* ignore */ }
        try { notification.close(); } catch (_e) { /* ignore */ }
      };
      const timer = setTimeout(function () {
        try { notification.close(); } catch (_e) { /* ignore */ }
      }, 15000);
      timers.add(timer);
      notification.onclose = function () { timers.delete(timer); };
      return { ok: true, channel: 'web' };
    }

    async function fire(title, body, tag, kind) {
      const host = await hostToast(title, body, tag);
      if (host.ok) return host;
      const web = await webToast(title, body, tag, kind);
      if (web.ok) return web;
      return { ok: false, error: host.error + '; ' + web.error };
    }

    function permissionText(permission, L) {
      if (permission === 'granted') return L.permissionGranted;
      if (permission === 'denied') return L.permissionDenied;
      if (permission === 'unsupported') return L.permissionUnsupported;
      return L.permissionDefault;
    }

    function NotificationSettingsRow() {
      const value = useNotifySettings();
      const [testing, setTesting] = useState(false);
      const [result, setResult] = useState(null);
      const L = localeCopy();
      const permission = notificationPermission();

      async function test() {
        setTesting(true);
        setResult(null);
        try {
          const response = await fire(L.appName, L.testBody, 'test-' + Date.now(), 'test');
          setResult(response);
        } finally {
          setTesting(false);
        }
      }

      return h('div', {
        style: {
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: '12px 20px',
          flexWrap: 'wrap',
          padding: '12px 0',
        },
      },
        h('div', { style: { flex: '1 1 260px', minWidth: 0 } },
          h('div', { style: { fontSize: 13, lineHeight: '19px', color: 'var(--dsw-alias-label-primary)' } }, L.foregroundLabel),
          h('div', { style: { marginTop: 3, fontSize: 11.5, lineHeight: '17px', color: 'var(--dsw-alias-label-tertiary)' } }, L.foregroundHint),
          h('div', { style: { marginTop: 4, fontSize: 11.5, lineHeight: '17px', color: 'var(--dsw-alias-label-tertiary)' } },
            L.permission + '：' + permissionText(permission, L))),
        h('div', {
          style: {
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'flex-end',
            gap: 8,
            minWidth: 150,
          },
        },
          h('label', {
            style: {
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              fontSize: 12.5,
              lineHeight: '18px',
              color: 'var(--dsw-alias-label-primary)',
              cursor: 'pointer',
            },
          },
            h('input', {
              type: 'checkbox',
              checked: value.notifyWhenFocused,
              onChange: (event) => updateSettings({ notifyWhenFocused: event.target.checked }),
              style: { accentColor: 'var(--dsw-alias-brand-primary)', width: 15, height: 15 },
            }),
            h('span', null, value.notifyWhenFocused ? L.on : L.off)),
          h('button', {
            type: 'button',
            disabled: testing,
            onClick: test,
            style: {
              background: 'transparent',
              border: '1px solid var(--dsw-alias-border-l2)',
              borderRadius: 6,
              color: 'var(--dsw-alias-label-primary)',
              cursor: testing ? 'default' : 'pointer',
              fontSize: 12.5,
              height: 30,
              opacity: testing ? 0.55 : 1,
              padding: '0 12px',
            },
          }, testing ? L.testing : L.test),
          result
            ? h('div', {
              style: {
                maxWidth: 320,
                textAlign: 'right',
                fontSize: 11.5,
                lineHeight: '17px',
                color: result.ok ? 'var(--dsw-alias-label-tertiary)' : 'var(--dsw-alias-state-error-primary)',
              },
            }, result.ok
              ? L.testOk + (result.channel === 'web' ? '（Web）' : '（Windows）')
              : L.testFail.replace('{reason}', String(result.error)))
            : null));
    }

    return {
      inject: ['sessions', 'slots'],
      apply(ctx) {
        const sessions = ctx.sessions;
        const L = localeCopy();
        let disposed = false;
        let heartbeat = null;
        let queued = null;

        function reportPresence() {
          if (disposed) return;
          let visible = false;
          let focused = false;
          try {
            visible = document.visibilityState === 'visible';
            focused = typeof document.hasFocus === 'function' && document.hasFocus();
          } catch (_e) { /* report the conservative defaults */ }
          void sendPresence({
            visible,
            focused,
            sessionId: viewedSessionId(sessions) || null,
            notifyWhenFocused: settings.notifyWhenFocused === true,
          });
        }

        function schedulePresence() {
          if (disposed) return;
          if (queued !== null) clearTimeout(queued);
          queued = setTimeout(function () {
            queued = null;
            reportPresence();
          }, 80);
        }

        presenceReporter = reportPresence;

        try {
          globalThis.__dshNotifyDemo = function (text) {
            return fire(L.appName, text || L.done, 'demo-' + Date.now(), 'demo');
          };
        } catch (_e) { /* ignore */ }

        try {
          ctx.effect(function () {
            return ctx.slots.inject('settings.general.group.notifications.item', function () {
              return ctx.slots.register({
                name: 'settings.general.group.notifications.item',
                id: 'dsh-notify',
                order: 10,
              }, NotificationSettingsRow);
            });
          }, 'dsh-notify: settings row');
        } catch (_e) { /* keep notifications working when the settings slot is unavailable */ }

        ctx.effect(function () {
          const cleanups = [];
          function listen(target, event) {
            try {
              target.addEventListener(event, schedulePresence);
              cleanups.push(function () { target.removeEventListener(event, schedulePresence); });
            } catch (_e) { /* ignore */ }
          }
          try {
            if (typeof window !== 'undefined') {
              listen(window, 'focus');
              listen(window, 'blur');
            }
            if (typeof document !== 'undefined') {
              listen(document, 'visibilitychange');
            }
            cleanups.push(sessions.list.subscribe(schedulePresence));
          } catch (_e) { /* ignore */ }
          heartbeat = setInterval(reportPresence, 15000);
          reportPresence();
          return function () {
            for (const cleanup of cleanups) {
              try { cleanup(); } catch (_e) { /* ignore */ }
            }
            if (heartbeat !== null) clearInterval(heartbeat);
            heartbeat = null;
            if (queued !== null) clearTimeout(queued);
            queued = null;
          };
        }, 'dsh-notify: host presence')

        ctx.effect(function () {
          return function () {
            disposed = true;
            if (presenceReporter === reportPresence) presenceReporter = null;
            for (const timer of timers) clearTimeout(timer);
            timers.clear();
            try { if (globalThis.__dshNotifyDemo) delete globalThis.__dshNotifyDemo; } catch (_e) { /* ignore */ }
          };
        }, 'dsh-notify: cleanup');
      },
    };
  },
});
