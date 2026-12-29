# My Binder

A personal Magic card scanner and collection tracker. `site/` is the app. `tools/build.py` makes its card and price files; `.github/workflows/update.yml` runs that every day and publishes everything to GitHub Pages.

Scan has two modes: Cards adds one card at a time, and Precon deck adds a whole Commander precon from its commander. Decklists come from MTGJSON.

Each deck has an Upgrade page that suggests swaps toward a Commander bracket within a budget (`site/upgrade.js`, data from `tools/advice.py`). Bracket limits and the fast mana list are written in those two files: update them when Wizards changes the brackets.

Scenes lists Scene Boxes and booster scenes (`tools/scenes.py`). New boxes appear by themselves; a new booster scene needs its tag added to `BOOSTER` there.

## Set up

1. Put these files in a public GitHub repository, on the `main` branch.
2. In the repository, open Settings, then Pages, and set Source to **GitHub Actions**.
3. Open Actions, choose "Update cards and prices", and run it.
4. Open the page address in Chrome on your phone, go to More and tap "Install on this phone" (or use the Chrome menu, Add to Home screen).

GitHub pauses the daily job after about 60 days without changes to a public repository. If the app says prices are old, open Actions and turn it back on.

The collection is stored on the phone, never in the repository. Use More > Save a backup.
