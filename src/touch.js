// Touch controls for walk mode: the left side of the screen is a joystick for
// moving, and dragging anywhere on the right side looks around.
// (In the map view, touch is handled by MapControls: one finger pans, two rotate and zoom.)

const STICK_RADIUS = 56; // pixels the thumb travels for full speed
const LOOK_SPEED = 0.005; // radians per pixel dragged

export function setupTouch(canvas, walker, isWalking) {
  const ring = document.getElementById('stick');
  const knob = document.getElementById('stick-knob');
  let movePointer = null; // the finger on the joystick
  let lookPointer = null; // the finger looking around
  let origin = { x: 0, y: 0 };
  let last = { x: 0, y: 0 };

  const releaseStick = () => {
    movePointer = null;
    walker.stick.x = 0;
    walker.stick.y = 0;
    ring.hidden = true;
  };

  canvas.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch' || !isWalking()) return;
    // keep receiving this finger's movement even if it slides over a button or panel
    canvas.setPointerCapture(e.pointerId);
    if (e.clientX < window.innerWidth * 0.45 && movePointer === null) {
      // the joystick appears wherever the thumb lands
      movePointer = e.pointerId;
      origin = { x: e.clientX, y: e.clientY };
      ring.style.left = `${origin.x}px`;
      ring.style.top = `${origin.y}px`;
      knob.style.transform = 'translate(-50%, -50%)';
      ring.hidden = false;
    } else if (lookPointer === null) {
      lookPointer = e.pointerId;
      last = { x: e.clientX, y: e.clientY };
    }
  });

  canvas.addEventListener('pointermove', (e) => {
    if (e.pointerId === movePointer) {
      let dx = (e.clientX - origin.x) / STICK_RADIUS;
      let dy = (e.clientY - origin.y) / STICK_RADIUS;
      const length = Math.hypot(dx, dy);
      if (length > 1) {
        dx /= length;
        dy /= length;
      }
      walker.stick.x = dx;
      walker.stick.y = -dy; // pushing up the screen walks forward
      knob.style.transform = `translate(calc(-50% + ${dx * STICK_RADIUS}px), calc(-50% + ${dy * STICK_RADIUS}px))`;
    } else if (e.pointerId === lookPointer) {
      walker.lookBy((e.clientX - last.x) * LOOK_SPEED, (e.clientY - last.y) * LOOK_SPEED);
      last = { x: e.clientX, y: e.clientY };
    }
  });

  const end = (e) => {
    if (e.pointerId === movePointer) releaseStick();
    if (e.pointerId === lookPointer) lookPointer = null;
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);

  // called when leaving walk mode
  return () => {
    releaseStick();
    lookPointer = null;
  };
}
