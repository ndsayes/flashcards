# Flashcards

A flashcards app for iPhone and computer. It opens from the home screen, works with no signal, and brings
wrong cards back sooner. There are no cards in this repository: each device downloads them from the owner's
private repository.

## How it works

- **Cards** are read from `cards.json` in a private data repository, with a GitHub token entered once per
  device. A copy stays on the device for offline use.
- **Progress** (ratings, your answers, notes, chats) is saved on the device at every tap, then synced to `progress.json` on
  the data repository's `progress` branch. If two devices changed the same card, the newer record wins.
- **Review:** a wrong card returns after 10 minutes. A right one returns after 1, 2, 4, then 7 days.
- **Search** on the first screen looks through every part of every card. Both names of a term in the glossary, such as a
  full name and its initials, find the same cards.
- **Your answers** go in the chat box. Each one is kept with its date and mark, and shown once the card is flipped.
- **Ask Claude** sends the open card, your answers and your question to a small relay, which holds the API key. The key is
  never in this repository or in the app.

## Files

| File | What it does |
|---|---|
| `index.html` | The page, and the list of addresses it may talk to |
| `app.js` | Screens, review order, sync and chat |
| `ui.js` | Draws text and pictures from the data on a card |
| `app.css` | Looks, light and dark |
| `DESIGN.md` | The design rules and the reasons for them |
| `sw.js` | Offline support |
| `test.js` | Self-check: `node test.js` |
| `tools/stamp.js` | Run before every push, so installed copies update: `node tools/stamp.js` |

No build step and nothing to install. GitHub Pages serves the files as they are.
