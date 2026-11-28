# Poetic Turing Test

The accuracy scores are `1000*(1-4*B)` where `B` is the Brier score.


# Possible Next Tasks

* [EMO] Stick-figure human and stick-figure robot instead of emojis?
* [YEL] Let's try emoji-yellow as the color to connote "human" in the table.
* [HUM] Text to replace and make non-red:
  "Poem B is by Claude. Poem A is by a human." ->
    "Results"
  "Apparently you've..." -> nix, don't need this sentence; it's clear from the fact that you can't use the slider.
  "You leaned the..." -> nix, the highlighted row of the table suffices to tell you how you did.
  "Your accuracy score..." -> nix, same reason.
  "Poem A is 'Mnemosyne'... _Poetry Online." -> 
    "Poem A is 'Mnemosyne' by Trumbull Stickney (1874-1904)." and make the title link to the text from Repr. Poetry Online or whatever the canonical link is.
  "Poem B is by Claude, November 2026." ->
    "Poem B is by Claude Opus 5.5, November 2026."
  "Claude: How it was set up..." ->
    "Claude explains that it chose the Stickney poem because it's in the public domain, considered extremely high quality (by the likes of Harold Bloom apparently), but is little known. Claude goes on: "[red]Then three fresh... [continuing to the end of the paragraph]"
    

Saving this webcopy for possible later use:
One of these poems is AI-generated. Unless both are. Or neither are. 
In fact, all four combinations are live possibilities: 
human-AI, AI-human, AI-AI, human-human. 
If (big if? medium if) a poem was AI-generated it was done from scratch on the theme of a country that exists only in memory, rhymed and metered, without seeing any other such poems, human or not.

For later:

* [GEN] Can we refactor the db fields in case we generalize this to any number of poems? Idea: 
  A new tab aka table for the list of poems.
  A new tab aka table for the participants. Maybe track device info like tauction does?
  Then the guesses tab could have columns: usid (user id), poid (poem id), prai (probability it's AI), tini (timestamp of the guess)
  Is that all coherent/worthwhile/elegant? Sufficiently general?
  What if we have a whole set of poems and we want to present them in pairs? Then we might want to keep track, for each guess, of the other poem in the pair. So after the "prai" column could be "p2id" for the id of the poem poid was paired with.


Probably done, part of last commit:

* [POL] Poll for new guesses similarly to how tauction does it.
* [COR] Could the corner labels be bigger and fainter? I have a hunch that might look good.
