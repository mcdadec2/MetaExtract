Scrolling Screenshot - Chrome extension
=======================================

Install (once)
1. Unzip scrolling-screenshot.zip somewhere you will keep it.
2. In Chrome, open chrome://extensions and turn on "Developer mode" (top right).
3. Click "Load unpacked" and pick the scrolling-screenshot folder.
4. Optional: pin it from the puzzle-piece menu so the icon is always visible.

Use
1. Open the page you want and click the extension icon (or press Alt+Shift+S).
2. Click "Capture this tab". The page scrolls one screen at a time and waits
   between scrolls so feeds can load. Keep that tab in front until it finishes;
   switching tabs stops the capture and saves what it has.
3. "Stop and save" in the popup ends it early. The icon badge shows progress.
4. Files land in Downloads/ScrollingScreenshots/:
     site_YYYY-MM-DD_HH-MM-SS.png  (the screenshot)
     site_YYYY-MM-DD_HH-MM-SS.txt  (URL, title, times, browser, screen, settings)
   Very tall captures are split into _part1.png, _part2.png, ... because Chrome
   cannot build a single image taller than about 32,000 pixels.

Settings (right-click the icon > Options, or "Settings" in the popup)
- Max length: stop after this many pixels of page (default 20,000).
- Scroll delay: wait after each scroll, 600-20,000 ms (default 1,500).
- Extra waits at the end of the page, scroll overlap, save folder,
  start from top, hide sticky headers after the first screen.

Limits
- Chrome's own pages (chrome://, the Web Store) cannot be captured.
- On pages that scroll inside an inner panel (many web apps and feeds),
  the extension scrolls the biggest panel on screen. The first screen is
  kept whole; after that only the panel's column continues down the image.
  The .txt says which was scrolled ("Scrolled:" line).
