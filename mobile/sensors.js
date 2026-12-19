// Real Phone Motion & Orientation Sensor Controller
// Reads hardware DeviceMotion (accelerometer + gyroscope) and DeviceOrientation APIs
// with proper iOS Safari click/touchend user-gesture permission handling,
// automatic iOS/Android sign calibration, screen-orientation compensation,
// shake/jolt extraction, and rotational Euler spin.

const G_STANDARD = 9.80665;
const DEG2RAD = Math.PI / 180;

export class PhoneSensorController {
  constructor({ onPermissionStateChange, onTapImpulse } = {}) {
    this.onPermissionStateChange = onPermissionStateChange || (() => {});
    this.onTapImpulse = onTapImpulse || (() => {});

    // Normalized gravity direction in current screen coordinates (+X right, +Y down)
    this.gxNorm = 0;
    this.gyNorm = 1;
    this.gzNorm = 0;

    // Linear shake acceleration in screen coordinates (m/s^2, inertial direction felt by sand/water)
    this.shakeX = 0;
    this.shakeY = 0;

    // In-plane spin velocity (rad/s) and angular acceleration (rad/s^2)
    this.omega = 0;
    this.alpha = 0;
    this._prevOmega = 0;
    this._lastMotionTs = 0;

    // Smooth world-light angle (tracks gravity direction so glass sheen & bubble glints shift with tilt)
    this.lightAngle = 0;

    // Sensor availability & iOS gesture detection
    this.hasHardwareMotion = false;
    this.hasHardwareOrientation = false;
    this._listenersAttached = false;
    this._requestInFlight = false;

    const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
    const hasTouch = typeof navigator !== 'undefined' && (navigator.maxTouchPoints > 0 || 'ontouchstart' in window);
    const hasRequestPerm = (
      typeof window !== 'undefined' &&
      ((typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') ||
       (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function'))
    );

    this.isTouchIOS = hasRequestPerm && (hasTouch || /iPhone|iPad|iPod/.test(ua));
    this.needsPermissionGesture = hasRequestPerm;
    this.permissionGranted = !hasRequestPerm;

    // Initial sign heuristic: iOS WebKit negates accelerationIncludingGravity vs W3C/Android.
    // Automatically cross-checked against deviceorientation when away from gimbal lock.
    const isIOS = /iPad|iPhone|iPod/.test(ua) || this.isTouchIOS;
    this.accelSign = isIOS ? -1 : 1;
    this._signVotes = 0;
    this._signLocked = false;

    // Latest orientation-derived gravity estimate (for cross-checking sign + orientation-only fallback)
    this._orientGx = 0;
    this._orientGy = 1;
    this._orientSafe = false;

    // Low-pass filtered raw accelerationIncludingGravity (in screen coords, m/s^2)
    this._lpAx = 0;
    this._lpAy = G_STANDARD;
    this._lpAz = 0;
    this._lpInit = false;

    this._lastKnockTs = 0;

    this._onMotion = this._handleDeviceMotion.bind(this);
    this._onOrientation = this._handleDeviceOrientation.bind(this);

    // Attach listeners immediately: on Android (and iOS sessions already granted) events flow at once!
    this._attachListeners();
  }

  _getScreenAngle() {
    if (typeof screen !== 'undefined' && screen.orientation && typeof screen.orientation.angle === 'number') {
      return ((screen.orientation.angle % 360) + 360) % 360;
    }
    if (typeof window !== 'undefined' && typeof window.orientation === 'number') {
      return ((window.orientation % 360) + 360) % 360;
    }
    return 0;
  }

  // Rotate a portrait-frame vector (vx0, vy0) into current screen coordinates (+X right, +Y down)
  _toScreenCoords(vx0, vy0) {
    const ang = this._getScreenAngle();
    if (ang === 90)  return { x: vy0,  y: -vx0 };
    if (ang === 270) return { x: -vy0, y: vx0 };
    if (ang === 180) return { x: -vx0, y: -vy0 };
    return { x: vx0, y: vy0 };
  }

  _attachListeners() {
    if (typeof window === 'undefined' || this._listenersAttached) return;
    this._listenersAttached = true;
    window.addEventListener('devicemotion', this._onMotion, { passive: true });
    window.addEventListener('deviceorientation', this._onOrientation, { passive: true });
  }

  _markGranted() {
    const wasGranted = this.permissionGranted;
    this.permissionGranted = true;
    this.needsPermissionGesture = false;
    this._attachListeners();
    if (!wasGranted) {
      this.onPermissionStateChange('granted');
    }
  }

  // MUST be called synchronously at the top of a `click` or `touchend` user gesture on iOS Safari!
  requestPermissionFromGesture() {
    if (this.permissionGranted || this._requestInFlight) return;

    const promises = [];
    this._requestInFlight = true;

    try {
      if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
        promises.push(DeviceMotionEvent.requestPermission());
      }
      if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
        promises.push(DeviceOrientationEvent.requestPermission());
      }
    } catch {
      this._requestInFlight = false;
      return;
    }

    if (promises.length === 0) {
      this._requestInFlight = false;
      this._markGranted();
      return;
    }

    Promise.allSettled(promises).then((results) => {
      this._requestInFlight = false;
      const anyGranted = results.some((r) => r.status === 'fulfilled' && r.value === 'granted');
      if (anyGranted) {
        // Re-bind cleanly so iOS starts dispatching events immediately after permission grant
        window.removeEventListener('devicemotion', this._onMotion);
        window.removeEventListener('deviceorientation', this._onOrientation);
        this._listenersAttached = false;
        this._markGranted();
      }
    });
  }

  _handleDeviceOrientation(e) {
    if (e.beta == null || e.gamma == null) return;
    this.hasHardwareOrientation = true;
    if (!this.permissionGranted) this._markGranted();

    const betaDeg = e.beta;
    const gammaDeg = e.gamma;
    const beta = betaDeg * DEG2RAD;
    const gamma = gammaDeg * DEG2RAD;

    // Standard orientation-to-gravity projection in portrait screen coordinates (+X right, +Y down)
    const gx0 = Math.sin(gamma) * Math.cos(beta);
    const gy0 = Math.sin(beta);
    const screenG = this._toScreenCoords(gx0, gy0);

    this._orientGx = screenG.x;
    this._orientGy = screenG.y;
    // Only trust Euler orientation for sign-voting when safely away from beta=±90° gimbal lock
    this._orientSafe = Math.abs(betaDeg) < 72 || Math.abs(gammaDeg) < 30;

    // Fallback for devices that emit deviceorientation without devicemotion
    if (!this.hasHardwareMotion) {
      this.gxNorm = this.gxNorm * 0.72 + screenG.x * 0.28;
      this.gyNorm = this.gyNorm * 0.72 + screenG.y * 0.28;
    }
  }

  _handleDeviceMotion(e) {
    const ag = e.accelerationIncludingGravity;
    if (!ag || (ag.x == null && ag.y == null)) return;

    this.hasHardwareMotion = true;
    if (!this.permissionGranted) this._markGranted();

    const now = performance.now();
    const dt = this._lastMotionTs > 0
      ? Math.min(0.1, Math.max(0.004, (now - this._lastMotionTs) / 1000))
      : 1 / 60;
    this._lastMotionTs = now;

    const rawX = ag.x || 0;
    const rawY = ag.y || 0;
    const rawZ = ag.z || 0;

    // Auto-calibrate iOS vs Android sign against gimbal-safe deviceorientation
    if (!this._signLocked && this._orientSafe) {
      const w3cScreen = this._toScreenCoords(-rawX, rawY);
      const oMag = Math.hypot(this._orientGx, this._orientGy);
      const aMag = Math.hypot(w3cScreen.x, w3cScreen.y);
      if (oMag > 0.35 && aMag > 2.8) {
        const dot = (w3cScreen.x * this._orientGx + w3cScreen.y * this._orientGy) / (oMag * aMag);
        if (dot > 0.6) this._signVotes++;
        else if (dot < -0.6) this._signVotes--;

        if (Math.abs(this._signVotes) >= 8) {
          this.accelSign = this._signVotes > 0 ? 1 : -1;
          this._signLocked = true;
          this._lpInit = false;
        }
      }
    }

    // Transform total specific force (gravity + inertial reaction to phone acceleration) into screen coords
    const s = this.accelSign;
    const totalScreen = this._toScreenCoords(-s * rawX, s * rawY);

    // Low-pass filter separates steady gravity from rapid shaking impulses
    if (!this._lpInit) {
      this._lpAx = totalScreen.x;
      this._lpAy = totalScreen.y;
      this._lpAz = rawZ;
      this._lpInit = true;
    } else {
      const lpBlend = 1 - Math.exp(-dt * 12.5);
      this._lpAx += (totalScreen.x - this._lpAx) * lpBlend;
      this._lpAy += (totalScreen.y - this._lpAy) * lpBlend;
      this._lpAz += (rawZ - this._lpAz) * lpBlend;
    }

    // Normalized gravity vector in screen space (naturally approaches 0 when phone lies flat!)
    let gx = this._lpAx / G_STANDARD;
    let gy = this._lpAy / G_STANDARD;
    const gz = this._lpAz / G_STANDARD;
    const gLen = Math.hypot(gx, gy);
    if (gLen > 1.15) {
      gx /= gLen;
      gy /= gLen;
    }
    this.gxNorm = gx;
    this.gyNorm = gy;
    this.gzNorm = gz;

    // Extract pure linear shake acceleration
    const lin = e.acceleration;
    let sx, sy, sz;
    if (lin && lin.x != null && lin.y != null) {
      const linScreen = this._toScreenCoords(-s * lin.x, s * lin.y);
      sx = linScreen.x;
      sy = linScreen.y;
      sz = lin.z || 0;
    } else {
      sx = totalScreen.x - this._lpAx;
      sy = totalScreen.y - this._lpAy;
      sz = rawZ - this._lpAz;
    }

    const sMag = Math.hypot(sx, sy);
    if (sMag < 0.28) {
      this.shakeX *= 0.65;
      this.shakeY *= 0.65;
    } else {
      const clampMag = Math.min(32, sMag - 0.22);
      const scale = clampMag / sMag;
      this.shakeX = sx * scale;
      this.shakeY = sy * scale;
    }

    // Detect crisp back-of-phone / glass-face physical knocks along Z axis
    if (Math.abs(sz) > 7.5 && (now - this._lastKnockTs) > 220) {
      this._lastKnockTs = now;
      this.onTapImpulse(Math.min(1.6, Math.abs(sz) / 10));
    }

    // In-plane rotation rate around Z axis (spinning phone like a steering wheel)
    const rr = e.rotationRate;
    if (rr && rr.alpha != null) {
      const omegaNow = Math.max(-14, Math.min(14, rr.alpha * DEG2RAD * s));
      const rawAlpha = (omegaNow - this._prevOmega) / dt;
      this.alpha = this.alpha * 0.6 + Math.max(-36, Math.min(36, rawAlpha)) * 0.4;
      this.omega = omegaNow;
      this._prevOmega = omegaNow;
    }
  }

  setSyntheticState({ gxNorm, gyNorm, shakeX = 0, shakeY = 0, omega = 0, alpha = 0 }) {
    if (gxNorm != null) this.gxNorm = gxNorm;
    if (gyNorm != null) this.gyNorm = gyNorm;
    this.shakeX = shakeX;
    this.shakeY = shakeY;
    this.omega = omega;
    this.alpha = alpha;
  }

  stepFrame(dt) {
    const decay = Math.exp(-dt * 11);
    this.shakeX *= decay;
    this.shakeY *= decay;
    this.alpha *= decay;
    this.omega *= Math.exp(-dt * 6);

    const gMag = Math.hypot(this.gxNorm, this.gyNorm);
    if (gMag > 0.14) {
      const targetAngle = Math.atan2(this.gxNorm, this.gyNorm);
      let diff = targetAngle - this.lightAngle;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      this.lightAngle += diff * (1 - Math.exp(-dt * 8));
    }
  }
}
