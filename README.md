# Poetic Turing Test

# Possible Next Tasks

- [NRD] The percentage numbers don't need to be red text.
- [NRM] Let's make the 2D slider clearer for nontechnical people:
  The dynamic lines below it can say, eg:
    "Poem A is human (with 51% certainty)"
    "Poem B is AI (with 78% certainty)"
  So those certainty numbers definitionally are >=51% (if not, they flip).
  Initially those lines can be 
    "Poem A is "
    "Poem B is "
  And then a large postit-note-style sign obscuring the rest of it:
    "Drag the dot above to make your prediction"
  Also, label the corners clearly:
    "Both AI"
    "Both human"
    "Poem A is human, poem B is AI"
    "Poem A is AI, poem B is human"
  Let's try nixing the axis labels and markings altogether. Just labeling the corners and the dynamic lines should make everything clear.
  Let's also try commenting out my instructions blurb and see if it's sufficiently self-explanatory.
  Any other ideas for making it visually intuitive what to do with the slider?
- [TXT] Drop the "Your guess is recorded" line
- [LNK] All the standard link preview and favicon stuff. Preview image can be a screenshot of the 2D slider.
- [BRI] Scale and flip the Brier score so perfect is score of 100, guessing 50% (not that we let you here) is a score of 0
- [RES] A very downpopped way to clear localstorage or whatever so you can hand your device to someone else to make their own guess.