# Design

This app follows the look first settled in the IB Technicals app. The full rules, with every size and colour,
are in that project's [DESIGN.md](https://github.com/ndsayes/ib-interview-prep/blob/main/DESIGN.md) and
[app.css](https://github.com/ndsayes/ib-interview-prep/blob/main/app.css). This page is the short version, plus
the choices that are particular to flashcards.

## Shared rules

| Rule | Why |
|---|---|
| Pale grey page with white cards by day, true black with dark grey cards at night. It follows the phone. | One look that suits both, with no setting to manage |
| One blue, used only for things you can tap. Numbers and progress stay black or white. | If it is blue, it does something |
| Green, amber and red only for right, half right and wrong | Colour carries one meaning |
| The phone's own font. 17px text, 34px screen titles, 21px card titles. | Reads like the rest of the phone |
| Thin 1px lines. No shadows, no colour fades. | The words are the loudest thing on the screen |
| 18px corners on cards, 11px on boxes inside them, fully round buttons | Shape says what is a button |
| Frosted bar at the bottom with four places, the current one in blue | Every main screen is one tap away |
| Buttons are small: 38 to 40px tall, 15px text, as wide as their words. The area a finger can hit is a little larger than what shows. The one exception is Show answer, which stays 48px tall and full width. | "Buttons are too big" was the note on the first version, and "keep Show answer as it was" on the second |
| Buttons shrink slightly while pressed (95%), cards a little less (98%) | A tap is felt straight away |
| Icon: a big white shape in a thin blue frame | "Too much blue" was the note on the first version |
| All movement is switched off when the phone asks for reduced motion | Accessibility |

## Particular to flashcards

- **The answer box sits directly under the question** on every screen size. Its two buttons are inside it: a small
  Check my answer on the left, and a round send arrow on the right that turns blue once there is something to send.
  It empties when sent.
- **Search sits at the top of the first screen** and works as you type, on the same screen, so the keyboard stays up.
  Cards with the words in the question come first, then in the answer, then anywhere else on the card.
- **The way back to Sections stays at the top** while a section's list scrolls under it. The list fades out beneath
  it, with no line or edge; the bottom bar keeps its line. On a card it scrolls away, so the card has the whole screen.
- **Going back returns to where you were** in a list. Opening a section from the list starts at its top.
- **The chat scrolls inside its own area**, and replies fade in word by word. The page moves up when you send, so
  the reply never hides behind the bar.
- **Show answer, and the two marks, sit on top of the bottom bar** as one block, always within reach of a thumb.
- **Finishing a set** fills the screen with green once, over the usual "Done for now" card.
- **Screens fade** into each other. The bottom bar stays still while they do.
- Pictures (statements, bridges, bars, timelines) keep their own colours, because there the colour is the lesson.
