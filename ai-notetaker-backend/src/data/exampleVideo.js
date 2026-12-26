// The "Try this video" example on the app's YouTube screen (owner Yes 25 Dec, dashboard row 25).
//
// Everything here was written in advance: opening the example copies this note (and its quiz and flashcards) into the person's
// notes. No captions fetch, no model call, no daily-allowance slot (services/exampleVideo.js, POST /api/uploads/example-video).
//
// Video: NASA Goddard, "Ozone 101: What Is the Ozone Hole?" (7:06), https://svs.gsfc.nasa.gov/14037. NASA: "the video in its
// entirety can be shared without permission". We keep only its spoken words (the YouTube captions, with obvious caption slips
// fixed) and our own notes written from them. Coordinator's recommendation; the OWNER HAS NOT PICKED YET (other candidates:
// oaDkph9yQBs Earth's Water Cycle, uUAvXYW5bmI 29 Days on the Edge). Only the app's "Try this video" button calls the route, and
// that app is not released before the pick, so serving this now reaches nobody but our test phone. `ready: false` turns it off
// (the route then answers 404 EXAMPLE_UNAVAILABLE).
//
// To swap the video: replace every field, bump `key` (a new key gives everyone one fresh copy).
module.exports = {
  ready: true,
  key: 'ozone101-1',
  videoId: 'Q15t5NQ1Aik',
  url: 'https://www.youtube.com/watch?v=Q15t5NQ1Aik',
  title: 'Ozone 101: What Is the Ozone Hole?',
  channel: 'NASA Goddard',
  thumbnail: 'https://i.ytimg.com/vi/Q15t5NQ1Aik/hqdefault.jpg',
  language: 'en',

  transcript: `Have you ever heard that something called the ozone layer is thinning? Or that your aerosol hairspray is what's causing it? Or that it leads to more severe sunburns and UV rays? This is referring to the ozone hole. But what exactly does it all mean? Welcome to Ozone 101.

The ozone hole's proper name is actually the Antarctic ozone hole, because when it forms, it forms over Antarctica. But before we get into what that is, let's first talk about what ozone itself is. Ozone is a gas comprised of three oxygen atoms. About 90% of the Earth's ozone exists in the stratosphere, the layer of the atmosphere that extends from eight to about 30 miles above the Earth's surface. In fact, the stratosphere is often referred to as the ozone layer. Ozone acts as a sunscreen around the Earth, filtering out harmful ultraviolet radiation, or UV rays, which are mainly absorbed in the stratosphere. Without an ozone layer, UV radiation would sterilize the Earth. With a damaged but still present ozone layer, there will be more sunburns, more skin cancer cases, increased cases of eye damage, the wilting and loss of trees and plants, and significantly lessened crop yields. Suffice it to say, ozone is pretty important for the planet.

So what causes the ozone hole? There are several major factors that together lead to the destruction of ozone, thus creating the ozone hole. Those factors are: one, very strong winds around the South Pole, or the polar vortex; two, the sun's rays; three, chlorine and bromine compounds from ozone-depleting substances; and four, cold temperatures below negative 109 degrees Fahrenheit in the stratosphere, which form a specific kind of cloud: polar stratospheric clouds.

The polar vortex forms in the Southern Hemisphere stratosphere during the winter as temperatures drop. And when sunlight returns to Antarctica in late winter and early spring, temperatures are still cold enough to form polar stratospheric clouds. And now there's also sunlight. Chemical reactions take place on the cloud particle surfaces, converting unreactive forms of chlorine and bromine into reactive chemicals. The vortex acts as a sort of container, confining the contents of the Antarctic stratosphere within its bounds, allowing the reactive chlorine and bromine compounds to destroy ozone molecules. That's when depletion can occur on a large scale with the presence of sunlight. The reactive chlorine and bromine compounds produced during winter begin to deplete ozone molecules by stealing one of their oxygen atoms, leaving just oxygen gas, or O2, in its wake. As long as polar stratospheric clouds are present, these reactions will occur over and over again until the ozone is nearly gone. This forms what we call the ozone hole. But that's really a misnomer. It's actually more of a thin layer.

In mid to late spring, the vortex begins to break up and the polar air depleted of ozone is mixed back into the rest of the Southern Hemisphere. The ozone hole is gone. Ozone depletion has still occurred; it's just no longer all concentrated in one small area. It's spread around the atmosphere.

So why is the ozone hole bigger and longer lasting in certain years? Well, it all comes down to weather. Just like some winters are colder and longer than others on the Earth's surface, the same goes for weather in the stratosphere. If the Antarctic stratosphere stays cold, the polar vortex and the ozone hole within it will persist. And in years with cold springtime temperatures, the polar vortex and the ozone hole are large.

Make no mistake, ozone depletion is not a natural thing. It stems from human emissions of chemicals called chlorofluorocarbons, or CFCs. In the early 1900s, refrigerators used toxic gases like ammonia and methyl chloride as refrigerants. Unfortunately, this led to fatalities as the toxic gases leaked out of the appliances. So the search began for a non-toxic and non-flammable chemical that could be used as a refrigerant. Thus the CFC was born. There are many types of CFCs, but the two most common are CFC-11 and CFC-12. In the 1930s, the production and consumption of CFCs began to skyrocket. By the early 1980s, over 300 million pounds of CFC-11 alone were being released into the atmosphere each year.

Then, in 1985, British researcher Joe Farman and his colleagues published their research on large seasonal ozone losses over Antarctica. Thanks to the combined efforts of the quick-acting science community, industry and policymakers, the Montreal Protocol was signed in 1987, restricting the production and consumption of CFCs. Every nation on Earth has now signed the Montreal Protocol. So for the record, your hairspray and aerosol deodorant haven't been harming ozone since these laws went into effect in the 80s.

But why do we still see an ozone hole today? First, CFCs have lifetimes of 50 to 100-plus years, and it will take some time for the concentration of CFCs in the atmosphere to drastically decline. Second, there are still CFCs being released into the atmosphere today. For example, as an old refrigerator or air conditioning unit deteriorates in a landfill, the CFCs within are slowly released. From the time a CFC is released into the air, it takes about five years for its impact to be felt over Antarctica, where depletion will occur. The CFCs emitted at the surface eventually rise into the tropical stratosphere. The ozone in the stratosphere blocks most of the sun's UV radiation, so the CFCs have to rise above most of the ozone layer before sunlight can then break them down. Once they get high enough, solar radiation releases the chlorine, most of which eventually goes into ozone-safe forms like hydrochloric acid and chlorine nitrate. When these compounds make their way to Antarctica, those chemical reactions start up. And if you're wondering why Antarctica: these reactions are unique to the polar regions because of their extreme low temperatures and presence of polar stratospheric clouds. One chlorine atom can destroy thousands of ozone molecules, and millions of tons of CFCs were pumped into the atmosphere from the 1920s through the early 1990s.

As CFC concentrations in the atmosphere continue to decline, the ozone hole is expected to gradually become less severe, and scientists expect the Antarctic ozone to recover back to healthy levels around the year 2070.`,

  summary: `## 🚀 Overview
• What the **Antarctic ozone hole** is and why it forms over Antarctica
• The four factors that destroy ozone, and why some years are worse
• How **CFCs** caused it, how the **Montreal Protocol** stopped them, and when ozone should recover

---

## 🔬 What Ozone Is
• Definition: *Ozone* – a gas made of **three oxygen atoms**
• About **90%** of Earth's ozone is in the **stratosphere**, about 8 to 30 miles up (the "ozone layer")
• It works as Earth's **sunscreen**, absorbing harmful **ultraviolet (UV) radiation**
• Without it, UV radiation would sterilize the Earth
• A damaged layer means:
  • more **sunburns**, **skin cancer** and **eye damage**
  • wilting and loss of trees and plants, and much **smaller crop yields**

---

## 🌀 What Causes the Ozone Hole
Four factors work together:
1. **Polar vortex**: very strong winds around the South Pole
2. **Sunlight**
3. **Chlorine and bromine** compounds from ozone-depleting substances
4. **Extreme cold**, below **-109 °F** in the stratosphere, which forms **polar stratospheric clouds**

### How it happens
1. The vortex forms over the Southern Hemisphere during **winter** as temperatures drop
2. In **late winter and early spring**, sunlight returns while it is still cold enough for the clouds
3. Reactions on the cloud particles turn unreactive chlorine and bromine into **reactive** chemicals
4. The vortex acts as a **container**, keeping those chemicals inside over Antarctica
5. They steal one oxygen atom from each ozone molecule, leaving **oxygen gas (O2)**
6. This repeats while the clouds last, until the ozone is **nearly gone**

> It is called a hole, but it is really a **thin layer** of ozone.

• In **mid to late spring** the vortex breaks up and the ozone-poor air mixes into the rest of the Southern Hemisphere
• The hole is gone, but the loss has still happened: it is just **spread out**

---

## 🌡️ Why Some Years Are Worse
• It comes down to **weather in the stratosphere**
• A stratosphere that **stays cold** keeps the vortex, and the hole, going longer
• Years with **cold springs** have a large vortex and a large hole

---

## 🏭 CFCs: The Human Cause
• Ozone depletion is **not natural**: it comes from human emissions of **chlorofluorocarbons (CFCs)**
• Early 1900s fridges used toxic **ammonia** and **methyl chloride**, and leaks killed people
• CFCs were made as a **non-toxic, non-flammable** refrigerant
• The most common types: **CFC-11** and **CFC-12**
• Use soared from the **1930s**; by the early 1980s over **300 million pounds** of CFC-11 a year were released

| Year | Event |
|------|-------|
| 1985 | **Joe Farman** and colleagues report large seasonal ozone losses over Antarctica |
| 1987 | The **Montreal Protocol** restricts making and using CFCs |
| Today | **Every nation** has signed it |

• Hairspray and aerosol deodorant have **not harmed ozone** since these laws took effect in the 1980s

---

## ⏳ Why There Is Still a Hole Today
• CFCs last **50 to 100+ years** in the atmosphere
• Some are **still released**, for example from old fridges and air conditioners breaking down in landfills
• A CFC takes about **5 years** to affect ozone over Antarctica:
  1. It rises into the **tropical stratosphere**
  2. Above most of the ozone layer, **sunlight breaks it down** and frees the chlorine
  3. Most chlorine ends up in ozone-safe forms: **hydrochloric acid** and **chlorine nitrate**
  4. In the extreme polar cold and clouds, these turn reactive again
• **One chlorine atom** can destroy **thousands** of ozone molecules
• **Millions of tons** of CFCs were released from the 1920s to the early 1990s

---

## 🌍 Recovery
• As CFC levels keep falling, the hole should slowly become **less severe**
• Scientists expect Antarctic ozone to return to healthy levels around **2070**`,

  quiz: [
    {
      question: 'What is ozone made of?',
      options: ['A) Two oxygen atoms', 'B) Three oxygen atoms', 'C) One oxygen and two hydrogen atoms', 'D) Chlorine and oxygen'],
      correct_answer: 'B',
      explanation: 'Ozone is a gas made of three oxygen atoms. Ordinary oxygen gas (O2) has two.',
    },
    {
      question: 'Where is about 90% of Earth\'s ozone found?',
      options: ['A) At ground level', 'B) In the clouds over the oceans', 'C) In the stratosphere, about 8 to 30 miles up', 'D) Above the stratosphere, in space'],
      correct_answer: 'C',
      explanation: 'About 90% of ozone is in the stratosphere, which is why it is called the ozone layer.',
    },
    {
      question: 'Which of these is NOT one of the four factors that create the ozone hole?',
      options: ['A) The polar vortex', 'B) Sunlight', 'C) Chlorine and bromine compounds', 'D) Warm ocean currents'],
      correct_answer: 'D',
      explanation: 'The four factors are the polar vortex, sunlight, chlorine and bromine compounds, and extreme cold that forms polar stratospheric clouds.',
    },
    {
      question: 'What did the Montreal Protocol of 1987 do?',
      options: ['A) Banned aerosol cans', 'B) Restricted making and using CFCs', 'C) Started measuring ozone over Antarctica', 'D) Required new kinds of refrigerators'],
      correct_answer: 'B',
      explanation: 'It restricted the production and consumption of CFCs, and every nation on Earth has now signed it.',
    },
    {
      question: 'Around what year do scientists expect Antarctic ozone to recover to healthy levels?',
      options: ['A) 2030', 'B) 2050', 'C) 2070', 'D) 2100'],
      correct_answer: 'C',
      explanation: 'CFCs last 50 to 100+ years, so recovery is slow: scientists expect healthy levels around 2070.',
    },
  ],

  flashcards: [
    { front: 'What is ozone?', back: 'A gas made of three oxygen atoms.' },
    { front: 'Where is most of Earth\'s ozone?', back: 'About 90% is in the stratosphere, roughly 8 to 30 miles above the surface.' },
    { front: 'What does the ozone layer do?', back: 'It acts as a sunscreen, absorbing harmful ultraviolet (UV) radiation.' },
    { front: 'Polar vortex', back: 'Very strong winds around the South Pole that trap the Antarctic stratosphere like a container.' },
    { front: 'Polar stratospheric clouds', back: 'Clouds that form below -109 °F; reactions on them turn chlorine and bromine reactive.' },
    { front: 'Why is the "ozone hole" a misnomer?', back: 'It is not a real hole: it is a very thin layer of ozone.' },
    { front: 'CFCs', back: 'Chlorofluorocarbons: man-made refrigerant chemicals that destroy ozone. Most common: CFC-11 and CFC-12.' },
    { front: 'Montreal Protocol', back: 'Signed in 1987; restricts making and using CFCs. Every nation has signed it.' },
    { front: 'Why is there still an ozone hole today?', back: 'CFCs last 50 to 100+ years, and some are still released, e.g. from old fridges in landfills.' },
    { front: 'How many ozone molecules can one chlorine atom destroy?', back: 'Thousands.' },
  ],
};
