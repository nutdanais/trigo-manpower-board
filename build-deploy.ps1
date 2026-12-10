# Rebuilds the clean "deploy" folder that gets dragged onto Netlify.
# Run this after any change to the app, then re-drag the deploy folder to Netlify.
$root = $PSScriptRoot
$deploy = Join-Path $root "deploy"
$vendor = Join-Path $deploy "vendor"
if (Test-Path $deploy) {
  # remove stale files but tolerate locks (OneDrive sync / open shell); overwrites below still refresh content
  Get-ChildItem -Recurse -File $deploy | ForEach-Object { try { Remove-Item -Force $_.FullName } catch {} }
}
New-Item -ItemType Directory -Force $vendor | Out-Null
Copy-Item (Join-Path $root "index.html") $deploy -Force
Copy-Item (Join-Path $root "styles.css") $deploy -Force
Copy-Item (Join-Path $root "app.js") $deploy -Force
# the crew mission link: its own page, with no app.js
Copy-Item (Join-Path $root "crew.html") $deploy -Force
Copy-Item (Join-Path $root "crew.css") $deploy -Force
Copy-Item (Join-Path $root "crew.js") $deploy -Force
# its home-screen install: own manifest and the service worker that keeps the page for no signal
Copy-Item (Join-Path $root "crew.webmanifest") $deploy -Force
Copy-Item (Join-Path $root "crew-sw.js") $deploy -Force
Copy-Item (Join-Path $root "crew-planner.js") $deploy -Force
Copy-Item (Join-Path $root "cloud.js") $deploy -Force
Copy-Item (Join-Path $root "planning.js") $deploy -Force
Copy-Item (Join-Path $root "charts.js") $deploy -Force
Copy-Item (Join-Path $root "xlsx-export.js") $deploy -Force
Copy-Item (Join-Path $root "report.js") $deploy -Force
Copy-Item (Join-Path $root "present.js") $deploy -Force
Copy-Item (Join-Path $root "bulk-edit.js") $deploy -Force
Copy-Item (Join-Path $root "employee-id.js") $deploy -Force
Copy-Item (Join-Path $root "mission-number.js") $deploy -Force
Copy-Item (Join-Path $root "mission-activity.js") $deploy -Force
Copy-Item (Join-Path $root "mission-workbook.js") $deploy -Force
Copy-Item (Join-Path $root "mission-import.js") $deploy -Force
Copy-Item (Join-Path $root "host-pin.js") $deploy -Force
Copy-Item (Join-Path $root "area-map.js") $deploy -Force
Copy-Item (Join-Path $root "host-map.js") $deploy -Force
Copy-Item (Join-Path $root "i18n.js") $deploy -Force
Copy-Item (Join-Path $root "i18n-th.js") $deploy -Force
Copy-Item (Join-Path $root "orgchart-pptx.js") $deploy -Force
Copy-Item (Join-Path $root "config.js") $deploy -Force
Copy-Item (Join-Path $root "version.js") $deploy -Force
Copy-Item (Join-Path $root "logo.svg") $deploy -Force
Copy-Item (Join-Path $root "manifest.webmanifest") $deploy -Force
Copy-Item (Join-Path $root "icons") $deploy -Recurse -Force
# the browser-only demo (/?demo): index.html loads demo/demo-gate.js on every visit
$demo = Join-Path $deploy "demo"
New-Item -ItemType Directory -Force $demo | Out-Null
foreach ($f in "demo-gate.js", "demo.js", "fake-db.js", "fake-client.js", "seed.js", "crew-demo.js") { Copy-Item (Join-Path $root "demo\$f") $demo -Force }
# the month's updates page, which the app's What's new popup opens after sign-in (WHATS_NEW in app.js); change the
# folder here when WHATS_NEW moves to the next month's page
$news = Join-Path $deploy "design\december-2026-updates"
New-Item -ItemType Directory -Force $news | Out-Null
Copy-Item (Join-Path $root "design\december-2026-updates\*") $news -Recurse -Force
# the user guide that Help & fixes opens (with Fixing problems), and /help/, its short address
$guide = Join-Path $deploy "design\user-guide"
New-Item -ItemType Directory -Force (Join-Path $guide "img") | Out-Null
Copy-Item (Join-Path $root "design\user-guide\index.html") $guide -Force
Copy-Item (Join-Path $root "design\user-guide\img\*") (Join-Path $guide "img") -Force
# the crew page's install guide (Thai), opened from the link at the bottom of crew.html
$crewGuide = Join-Path $deploy "design\crew-install"
New-Item -ItemType Directory -Force (Join-Path $crewGuide "img") | Out-Null
Copy-Item (Join-Path $root "design\crew-install\index.html") $crewGuide -Force
Copy-Item (Join-Path $root "design\crew-install\img\*") (Join-Path $crewGuide "img") -Force
New-Item -ItemType Directory -Force (Join-Path $deploy "help") | Out-Null
Copy-Item (Join-Path $root "help\index.html") (Join-Path $deploy "help") -Force
if (Test-Path (Join-Path $root "logo.png")) { Copy-Item (Join-Path $root "logo.png") $deploy -Force }
if (Test-Path (Join-Path $root "logo-on-navy.png")) { Copy-Item (Join-Path $root "logo-on-navy.png") $deploy -Force }
Copy-Item (Join-Path $root "vendor\supabase-2.120.0.min.js") $vendor -Force
Copy-Item (Join-Path $root "vendor\html2canvas.min.js") $vendor -Force
Copy-Item (Join-Path $root "vendor\exceljs.min.js") $vendor -Force
Copy-Item (Join-Path $root "vendor\jszip.min.js") $vendor -Force
Copy-Item (Join-Path $root "vendor\pptxgen.min.js") $vendor -Force
# the Map (host-map.js) loads Leaflet the first time a map opens
Copy-Item (Join-Path $root "vendor\leaflet.min.js") $vendor -Force
Copy-Item (Join-Path $root "vendor\leaflet.css") $vendor -Force
Write-Host "deploy/ folder rebuilt. Drag it onto Netlify to publish." -ForegroundColor Green
