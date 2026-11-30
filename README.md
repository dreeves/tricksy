# Poetic Turing Test

The accuracy scores are `1000*(1-4*B)` where `B` is the Brier score.


# Possible Next Tasks

* [ART] Longer Turing test and model the UI on https://github.com/lkesteloot/ai-art-turing-test
* [SEC] A secret URL to skip the Turing test and see the results:
  tricksy.dreev.es/secretlyskipturing
  (of course this is a public repo so it's honor system not to use that URL but at least keep it out of the sourcery transcript)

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


Probably done but may want to double check:

* [POL] Poll for new guesses similarly to how tauction does it.
