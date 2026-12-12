// ############################################################################
// JOB: a pure "paint the dots" function. Give it the slate plus where the
// camera is and how zoomed in it is, it paints. It remembers nothing, touches
// no React, so it is easy to understand and test on its own.
// ############################################################################

import { DOT_GRID_CELL_SIZE, DOT_GRID_DOT_COLOR, MIN_DOT_RADIUS_ON_SCREEN } from "./constants";

// The facts the painter needs, bundled into one labelled package. Named fields
// are harder to mix up than four loose numbers in a row.
type PaintDotGridOptions = {
  // The slate element to paint on.
  dotGridCanvas: HTMLCanvasElement;
  // How far the slate has been dragged sideways, in slate units.
  cameraOffsetX: number;
  // How far the slate has been dragged up or down, in slate units.
  cameraOffsetY: number;
  // How zoomed in we are. 1 is normal, 2 is twice as big, 0.5 is half size.
  zoomLevel: number;
};

// Normal "remainder" maths gives negative answers for negative numbers
// (-3 % 20 is -3). We want the answer to always land between 0 and the divisor,
// so -3 becomes 17. This keeps the grid wrapping smoothly when dragged left or up.
function positiveRemainder(value: number, divisor: number) {
  return ((value % divisor) + divisor) % divisor;
}

// Wipes the slate and paints a fresh grid of dots for the current camera.
export function paintDotGrid({
  dotGridCanvas,
  cameraOffsetX,
  cameraOffsetY,
  zoomLevel,
}: PaintDotGridOptions) {
  // Ask the slate for its "pen" (the 2D drawing tool). If the browser refuses
  // to hand one over, nothing can be drawn, so quit quietly.
  const slateContext = dotGridCanvas.getContext("2d");
  if (!slateContext) return;

  // Slate size as the person sees it, in CSS pixels. We use this instead of
  // slate.width because that one gets inflated on sharp (retina) screens.
  const slateCssWidth = dotGridCanvas.clientWidth;
  const slateCssHeight = dotGridCanvas.clientHeight;

  // Erase the previous frame so old dots do not smear into the new ones.
  slateContext.clearRect(0, 0, slateCssWidth, slateCssHeight);

  // Pick the dot colour before painting.
  slateContext.fillStyle = DOT_GRID_DOT_COLOR;

  // Gap between neighbouring dots on the actual screen. Zoom in and the dots
  // spread apart, zoom out and they bunch up.
  const dotSpacingOnScreen = DOT_GRID_CELL_SIZE * zoomLevel;

  // Where the first dot at the top-left goes. The slate can be dragged miles
  // away, but a grid looks the same after every whole cell, so only the
  // leftover distance matters. That leftover is what makes the dots appear to
  // slide as you drag, without us ever painting off-screen dots.
  const firstVisibleDotScreenX = positiveRemainder(cameraOffsetX, DOT_GRID_CELL_SIZE) * zoomLevel;
  const firstVisibleDotScreenY = positiveRemainder(cameraOffsetY, DOT_GRID_CELL_SIZE) * zoomLevel;

  // Dot size on screen. Never smaller than the minimum so the grid stays
  // visible when zoomed out, and grows gently as you zoom in.
  const dotRadiusOnScreen = Math.max(MIN_DOT_RADIUS_ON_SCREEN, zoomLevel);

  // Start one new shape. We add every dot to this single shape and paint it in
  // one go at the end, which is far faster than painting thousands of dots one by one.
  slateContext.beginPath();

  // Walk left to right, one column of dots at a time, until we pass the right edge.
  for (
    let dotScreenX = firstVisibleDotScreenX;
    dotScreenX <= slateCssWidth;
    dotScreenX += dotSpacingOnScreen
  ) {
    // Walk top to bottom down this column until we pass the bottom edge.
    for (
      let dotScreenY = firstVisibleDotScreenY;
      dotScreenY <= slateCssHeight;
      dotScreenY += dotSpacingOnScreen
    ) {
      // Lift the pen and put it at the right edge of where this circle begins.
      // Skipping this would draw stray lines linking each dot to the previous one.
      slateContext.moveTo(dotScreenX + dotRadiusOnScreen, dotScreenY);
      // Trace a full circle (0 to 2 times pi radians is one complete turn) around the dot's centre.
      slateContext.arc(dotScreenX, dotScreenY, dotRadiusOnScreen, 0, Math.PI * 2);
    }
  }

  // Fill in every circle we traced, all in one go.
  slateContext.fill();
}
