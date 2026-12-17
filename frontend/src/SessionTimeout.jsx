import { useEffect, useRef, useState } from 'react';

const HEARTBEAT_INTERVAL_MS = 60 * 1000;

function formatRemaining(milliseconds) {
  const totalSeconds = Math.max(0, Math.ceil(milliseconds / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = String(totalSeconds % 60).padStart(2, '0');
  return `${minutes} 分 ${seconds} 秒`;
}

function formatCountdown(milliseconds) {
  const totalSeconds = Math.max(0, Math.ceil(milliseconds / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = String(Math.floor((totalSeconds % 3600) / 60)).padStart(2, '0');
  const seconds = String(totalSeconds % 60).padStart(2, '0');
  return hours ? `${hours}:${minutes}:${seconds}` : `${minutes}:${seconds}`;
}

export default function SessionTimeout({ session, onSessionChange, onExpired }) {
  const [now, setNow] = useState(Date.now());
  const [heartbeatError, setHeartbeatError] = useState('');
  const [absoluteWarningDismissed, setAbsoluteWarningDismissed] = useState(false);
  const lastActivityAt = useRef(0);
  const lastHeartbeatAt = useRef(0);
  const lastExpiryCheckAt = useRef(0);
  const serverClockOffset = useRef(0);
  const heartbeatPromise = useRef(null);
  const previousAbsoluteExpiry = useRef(null);
  const sessionTiming = useRef(session);
  const callbacks = useRef({ onSessionChange, onExpired });
  sessionTiming.current = session;
  callbacks.current = { onSessionChange, onExpired };

  const sessionActive = Boolean(session);

  useEffect(() => {
    if (!session) {
      lastActivityAt.current = 0;
      lastHeartbeatAt.current = 0;
      previousAbsoluteExpiry.current = null;
      setHeartbeatError('');
      setAbsoluteWarningDismissed(false);
      return;
    }

    const serverActivityAt = session.idleExpiresAt - session.idleTimeoutMs;
    serverClockOffset.current = session.serverNow - Date.now();
    if (previousAbsoluteExpiry.current !== session.absoluteExpiresAt) {
      lastActivityAt.current = serverActivityAt;
      lastHeartbeatAt.current = Date.now();
      previousAbsoluteExpiry.current = session.absoluteExpiresAt;
      setAbsoluteWarningDismissed(false);
    } else {
      lastActivityAt.current = Math.max(lastActivityAt.current, serverActivityAt);
    }
    setNow(Date.now());
  }, [session?.absoluteExpiresAt, session?.idleExpiresAt, session?.idleTimeoutMs]);

  async function sendHeartbeat(force = false) {
    const currentTime = Date.now();
    if (!force && currentTime - lastHeartbeatAt.current < HEARTBEAT_INTERVAL_MS) return false;
    if (heartbeatPromise.current) return heartbeatPromise.current;

    lastHeartbeatAt.current = currentTime;
    const pending = (async () => {
      try {
        const response = await fetch('/api/auth/session/heartbeat', { method: 'POST' });
        if (response.status === 401) {
          callbacks.current.onExpired();
          return false;
        }
        const result = await response.json().catch(() => null);
        if (!response.ok) throw new Error(result?.message || `登入狀態確認失敗（${response.status}）`);
        if (!result || !Number.isFinite(result.idleExpiresAt)
          || !Number.isFinite(result.absoluteExpiresAt) || !Number.isFinite(result.serverNow)
          || !Number.isFinite(result.idleTimeoutMs) || !Number.isFinite(result.maxDurationMs)
          || !Number.isFinite(result.warningMs)) {
          throw new Error('登入狀態回應格式無效，請重新確認登入狀態。');
        }
        callbacks.current.onSessionChange(result);
        setHeartbeatError('');
        return true;
      } catch (error) {
        setHeartbeatError(error.message || '目前無法確認登入狀態，請檢查網路連線。');
        return false;
      } finally {
        heartbeatPromise.current = null;
      }
    })();
    heartbeatPromise.current = pending;
    return pending;
  }

  useEffect(() => {
    if (!sessionActive) return undefined;
    const timer = window.setInterval(() => {
      const currentTime = Date.now();
      const serverTime = currentTime + serverClockOffset.current;
      setNow(currentTime);
      if (serverTime >= Math.min(
        session.absoluteExpiresAt,
        Math.max(session.idleExpiresAt, lastActivityAt.current + session.idleTimeoutMs),
      ) && currentTime - lastExpiryCheckAt.current >= 10 * 1000) {
        lastExpiryCheckAt.current = currentTime;
        sendHeartbeat(true);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [sessionActive]);

  useEffect(() => {
    if (!sessionActive) return undefined;
    const recordActivity = () => {
      const serverTime = Date.now() + serverClockOffset.current;
      lastActivityAt.current = serverTime;
      const idleTimeLeft = (sessionTiming.current?.idleExpiresAt || 0) - serverTime;
      sendHeartbeat(idleTimeLeft <= HEARTBEAT_INTERVAL_MS + 5000);
    };
    const events = ['pointerdown', 'pointermove', 'keydown', 'touchstart', 'wheel'];
    events.forEach((eventName) => document.addEventListener(eventName, recordActivity, { passive: true }));
    return () => events.forEach((eventName) => document.removeEventListener(eventName, recordActivity));
  }, [sessionActive]);

  if (!session) return null;

  const idleExpiresAt = Math.max(
    session.idleExpiresAt,
    lastActivityAt.current + session.idleTimeoutMs,
  );
  const absoluteExpiresAt = session.absoluteExpiresAt;
  const absoluteLimitIsSooner = absoluteExpiresAt <= idleExpiresAt;
  const expiresAt = Math.min(idleExpiresAt, absoluteExpiresAt);
  const remaining = expiresAt - (now + serverClockOffset.current);
  const expired = remaining <= 0;
  const idleMinutes = Math.round(session.idleTimeoutMs / 60_000);
  const maximumHours = Math.round(session.maxDurationMs / (60 * 60 * 1000));
  const shouldWarn = remaining > 0 && remaining <= session.warningMs
    && (!absoluteLimitIsSooner || !absoluteWarningDismissed);

  return (
    <>
      <span className={`session-time-remaining${remaining <= session.warningMs ? ' is-warning' : ''}`} title="距離自動登出的剩餘時間">
        <span>登出倒數</span>
        <strong>{formatCountdown(remaining)}</strong>
      </span>
      {(expired || shouldWarn) && (
        <div className="session-timeout-backdrop">
          <section className="session-timeout-dialog" role="alertdialog" aria-modal="true" aria-labelledby="session-timeout-title">
            <h2 id="session-timeout-title">
              {expired ? '正在確認登入狀態' : absoluteLimitIsSooner ? '登入時間即將到期' : '即將自動登出'}
            </h2>
            {expired ? (
              <p>登入期限已到，正在確認並結束登入狀態。</p>
            ) : absoluteLimitIsSooner ? (
              <p>單次登入最長 {maximumHours} 小時，這個上限不能延長。請先儲存資料，並準備重新登入；約 {formatRemaining(remaining)} 後將自動登出。</p>
            ) : (
              <p>您已一段時間沒有操作，約 {formatRemaining(remaining)} 後將自動登出。按「繼續使用」可重新計算 {idleMinutes} 分鐘；單次登入仍以 {maximumHours} 小時為上限。</p>
            )}
            {heartbeatError && <p className="session-timeout-error" role="alert">{heartbeatError}</p>}
            <div className="session-timeout-actions">
              {expired ? (
                <button type="button" className="primary-action" onClick={() => sendHeartbeat(true)}>重新確認</button>
              ) : absoluteLimitIsSooner ? (
                <button type="button" className="primary-action" onClick={() => setAbsoluteWarningDismissed(true)}>知道了</button>
              ) : (
                <button type="button" className="primary-action" onClick={() => sendHeartbeat(true)}>繼續使用</button>
              )}
              <button type="button" className="session-timeout-logout" onClick={() => callbacks.current.onExpired()}>立即登出</button>
            </div>
          </section>
        </div>
      )}
    </>
  );
}
