// ############################################################################
// JOB: keeps the slate crisp. Phones and retina screens pack several real
// pixels into one CSS pixel, so a slate left alone looks blurry on them.
// ############################################################################

import { type RefObject, useLayoutEffect } from "react";

// Matches the slate's inner drawing size to the screen's real pixels, now and
// again every time the browser window is resized.
export function useSlateResolutionSync(
  dotGridCanvasRef: RefObject<HTMLCanvasElement | null>,
  redrawDotGridAndSyncItemsStage: () => void,
) {
  // useLayoutEffect (not the usual useEffect) on purpose. Resizing a slate wipes
  // it clean. useLayoutEffect runs before the browser shows anything, so the
  // person never sees a blank or blurry slate for a split second. This is the
  // one spot in the slate where that timing really matters.
  useLayoutEffect(() => {
    // Grab the real slate. If it does not exist yet, there is nothing to resize.
    const dotGridCanvas = dotGridCanvasRef.current;
    if (!dotGridCanvas) return;

    // The work to do on first load and on every window resize.
    const resizeSlateBufferToPhysicalPixels = () => {
      // How many real screen pixels sit inside one CSS pixel. Normal screens: 1.
      // Retina and many phones: 2 or 3. Falls back to 1 if the browser gives nothing.
      const physicalPixelsPerCssPixel = window.devicePixelRatio || 1;

      // Size the slate takes up on the page, in CSS pixels.
      const slateCssWidth = dotGridCanvas.clientWidth;
      const slateCssHeight = dotGridCanvas.clientHeight;

      // Make the hidden drawing area as many real pixels as the screen has, so dots look sharp.
      dotGridCanvas.width = Math.round(slateCssWidth * physicalPixelsPerCssPixel);
      dotGridCanvas.height = Math.round(slateCssHeight * physicalPixelsPerCssPixel);

      // Get the slate's drawing pen.
      const slateContext = dotGridCanvas.getContext("2d");
      if (slateContext) {
        // Tell the pen to scale everything up automatically, so the rest of our
        // code can keep thinking in normal CSS pixels while the slate paints in real ones.
        slateContext.setTransform(physicalPixelsPerCssPixel, 0, 0, physicalPixelsPerCssPixel, 0, 0);
      }

      // Resizing erased the slate, so paint the dots again.
      redrawDotGridAndSyncItemsStage();
    };

    // Do it once right away so the first paint is already sharp.
    resizeSlateBufferToPhysicalPixels();
    // And again whenever the window changes size.
    window.addEventListener("resize", resizeSlateBufferToPhysicalPixels);

    // Cleanup: when this component goes away (or the effect reruns), stop
    // listening, so we do not leave a forgotten listener running.
    return () => {
      window.removeEventListener("resize", resizeSlateBufferToPhysicalPixels);
    };
  }, [dotGridCanvasRef, redrawDotGridAndSyncItemsStage]);
}
