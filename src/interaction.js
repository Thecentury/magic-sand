// Tactile Frame Rotation & Interaction Controller
// Supports:
// - Free 360° arbitrary rotation by grabbing & dragging anywhere on the frame (mouse & touch)
// - Weighted spring-damper feel + flick inertia + gentle cardinal resting detents (~7°)
// - Smooth animated 180° flip and ±90° turns with authentic physical angular velocity
// - Gentle physical glass tap (with subtle visual vibration feedback)

const TWO_PI = Math.PI * 2;
const HALF_PI = Math.PI * 0.5;

function shortestAngleDiff(from, to) {
  let d = (to - from) % TWO_PI;
  if (d > Math.PI) d -= TWO_PI;
  if (d < -Math.PI) d += TWO_PI;
  return d;
}

export class FrameInteraction {
  constructor(canvas, renderer, sim, onFirstInteract) {
    this.canvas = canvas;
    this.renderer = renderer;
    this.sim = sim;
    this.onFirstInteract = onFirstInteract;
    this.hasInteracted = false;

    this.angle = 0;
    this.omega = 0;

    // Direct pointer drag state
    this.isDragging = false;
    this.pointerId = null;
    this.dragTargetAngle = 0;
    this.prevPointerAngle = 0;

    // Smooth programmatic animation (for Flip 180° / Turn 90° buttons & keyboard)
    this.anim = null; // { startAngle, delta, elapsed, duration }

    // Subtle visual micro-shake on glass tap
    this.shakeX = 0;
    this.shakeY = 0;
    this.shakeTime = 0;

    this._bindEvents();
  }

  _markInteracted() {
    if (!this.hasInteracted) {
      this.hasInteracted = true;
      if (this.onFirstInteract) this.onFirstInteract();
    }
  }

  _getPointerPos(e) {
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    };
  }

  _bindEvents() {
    const canvas = this.canvas;

    canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      const pos = this._getPointerPos(e);
      if (!this.renderer.isPointInsideFrame(pos.x, pos.y)) return;

      const dx = pos.x - this.renderer.centerX;
      const dy = pos.y - this.renderer.centerY;
      // Avoid angular singularity right at dead-center (within 10px)
      if (Math.hypot(dx, dy) < 10) return;

      this._markInteracted();
      this.anim = null;
      this.isDragging = true;
      this.pointerId = e.pointerId;
      this.prevPointerAngle = Math.atan2(dy, dx);
      this.dragTargetAngle = this.angle;
      canvas.setPointerCapture(e.pointerId);
      canvas.classList.add('grabbing');
    });

    canvas.addEventListener('pointermove', (e) => {
      const pos = this._getPointerPos(e);
      if (!this.isDragging) {
        const inside = this.renderer.isPointInsideFrame(pos.x, pos.y);
        canvas.classList.toggle('grabbable', inside);
        return;
      }
      if (e.pointerId !== this.pointerId) return;

      const dx = pos.x - this.renderer.centerX;
      const dy = pos.y - this.renderer.centerY;
      if (Math.hypot(dx, dy) < 12) return;

      const curAngle = Math.atan2(dy, dx);
      const delta = shortestAngleDiff(this.prevPointerAngle, curAngle);
      this.prevPointerAngle = curAngle;
      this.dragTargetAngle += delta;
    });

    const endDrag = (e) => {
      if (!this.isDragging || e.pointerId !== this.pointerId) return;
      this.isDragging = false;
      this.pointerId = null;
      canvas.classList.remove('grabbing');
      try {
        canvas.releasePointerCapture(e.pointerId);
      } catch {
        // ignore if already released
      }
    };

    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);

    // Subtle mouse wheel rotation when hovering the frame (for effortless fine tilting)
    canvas.addEventListener('wheel', (e) => {
      const pos = this._getPointerPos(e);
      if (!this.renderer.isPointInsideFrame(pos.x, pos.y)) return;
      e.preventDefault();
      this._markInteracted();
      this.anim = null;
      const step = Math.max(-0.22, Math.min(0.22, e.deltaY * 0.0014));
      this.angle += step;
      this.omega = step * 18;
    }, { passive: false });
  }

  // Smoothly animate a turn by deltaRad (e.g. +PI for 180° flip, ±PI/2 for 90° turn)
  animateBy(deltaRad, duration = 0.72) {
    this._markInteracted();
    // If already mid-animation, chain cleanly from its target so rapid clicks feel responsive
    const baseAngle = this.anim
      ? this.anim.startAngle + this.anim.delta
      : this.angle;

    // Snap target cleanly to nearest exact 90° multiple when turning by 90° or 180°
    let target = baseAngle + deltaRad;
    const nearestCardinal = Math.round(target / HALF_PI) * HALF_PI;
    if (Math.abs(target - nearestCardinal) < 0.22) {
      target = nearestCardinal;
    }

    this.isDragging = false;
    this.anim = {
      startAngle: this.angle,
      delta: target - this.angle,
      elapsed: 0,
      duration,
    };
  }

  flip180() {
    this.animateBy(Math.PI, 0.76);
  }

  turn90CW() {
    this.animateBy(HALF_PI, 0.56);
  }

  turn90CCW() {
    this.animateBy(-HALF_PI, 0.56);
  }

  tapGlass() {
    this._markInteracted();
    this.sim.triggerTap(1.0);
    this.shakeTime = 0.22;
  }

  resetAngle() {
    this.anim = null;
    this.isDragging = false;
    this.angle = 0;
    this.omega = 0;
    this.dragTargetAngle = 0;
  }

  getDisplayDegrees() {
    let deg = Math.round((this.angle * 180) / Math.PI) % 360;
    if (deg < 0) deg += 360;
    return deg;
  }

  update(dt) {
    const clampedDt = Math.min(dt, 1 / 30);

    if (this.isDragging) {
      // Weighted critically-damped spring toward pointer angle
      const err = this.dragTargetAngle - this.angle;
      const stiffness = 135;
      const damping = 21;
      const acc = err * stiffness - this.omega * damping;
      this.omega += acc * clampedDt;
      // Clamp peak angular speed so vigorous flicks feel physical without blowing up fluid
      if (this.omega > 11) this.omega = 11;
      else if (this.omega < -11) this.omega = -11;
      this.angle += this.omega * clampedDt;
    } else if (this.anim) {
      this.anim.elapsed += clampedDt;
      const t = Math.min(1, this.anim.elapsed / this.anim.duration);
      // Smooth sine ease-in-out with exact analytical derivative for real Euler slosh!
      const eased = 0.5 - 0.5 * Math.cos(Math.PI * t);
      const nextAngle = this.anim.startAngle + this.anim.delta * eased;
      this.omega = (this.anim.delta * Math.PI * 0.5 / this.anim.duration) * Math.sin(Math.PI * t);
      this.angle = nextAngle;
      if (t >= 1) {
        this.angle = this.anim.startAngle + this.anim.delta;
        this.omega = 0;
        this.anim = null;
      }
    } else {
      // Free coasting with viscous pivot friction
      this.omega *= Math.exp(-5.8 * clampedDt);
      this.angle += this.omega * clampedDt;

      // Gentle magnetic resting detent ONLY when very close (~6.5 deg) to a flat edge (0/90/180/270)
      // At any other angle, the frame stays tilted right where the user left it!
      if (Math.abs(this.omega) < 0.75) {
        const nearestCardinal = Math.round(this.angle / HALF_PI) * HALF_PI;
        const diff = nearestCardinal - this.angle;
        if (Math.abs(diff) < 0.115) {
          this.omega += diff * 32 * clampedDt;
          this.omega *= Math.exp(-7.5 * clampedDt);
          this.angle += this.omega * clampedDt;
          if (Math.abs(diff) < 0.002 && Math.abs(this.omega) < 0.01) {
            this.angle = nearestCardinal;
            this.omega = 0;
          }
        } else if (Math.abs(this.omega) < 0.01) {
          this.omega = 0;
        }
      }
    }

    // Visual tap vibration decay
    if (this.shakeTime > 0) {
      this.shakeTime = Math.max(0, this.shakeTime - clampedDt);
      const env = (this.shakeTime / 0.22);
      const amp = 3.2 * env * env;
      this.shakeX = Math.sin(this.shakeTime * 110) * amp;
      this.shakeY = Math.cos(this.shakeTime * 95) * amp;
    } else {
      this.shakeX = 0;
      this.shakeY = 0;
    }

    return { angle: this.angle, omega: this.omega };
  }
}
