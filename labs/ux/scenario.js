// Offline source. Each tick emits text. Cancellation retains already rendered words.
window.createScenario = function createScenario() {
  const notes = [
    "Where does the story begin?",
    "At the depot, after the last shift.",
    "Keep the camera inside the bus.",
    "Why is he still here?",
    "Start on the clock.",
    "What can we hear?",
    "A fan turning overhead.",
    "His fingers tap the wheel.",
    "Leave a beat of silence.",
    "Cut the radio cue.",
    "Who notices him?",
    "A kid going home after practice.",
    "The boy knocks on the glass.",
    "Would he know this driver?",
    "Let them meet for the first time.",
    "Which detail tells us the time?",
    "The dashboard clock reads 11:58.",
    "Two minutes left in the day.",
    "That line explains the image.",
    "We can drop it.",
    "Does he have a name?",
    "Let the boy call him uncle.",
    "The driver glances across the road.",
    "Give the glance a reason.",
    "A bakery shutter comes down.",
    "Who is he waiting for?",
    "His mother. She works across the street.",
    "He says one word. أمي.",
    "Let the audience connect the dots.",
    "I moved the reveal to the middle.",
    "What should stay with us after the last frame?",
    "The quiet of a city shutting down, and someone who still waits.",
    "The engine ticks. A blue coat appears under the streetlight.",
    "The coat is a good clue. Can we avoid explaining who she is twice?",
    "I’d let the doors opening carry the ending. I’ve put that option beside the draft.",
  ];
  function stream({ onText, onEnd }) {
    const words =
      "What if the boy starts to leave, then notices the driver move his own bag off the front seat? Across the street the bakery goes dark. We see a woman step into the light.".split(
        " ",
      );
    const timer = setInterval(() => {
      onText(`${words.shift()} `);
      if (!words.length) {
        clearInterval(timer);
        onEnd("I’d keep the empty seat. It tells us who he’s saving it for.");
      }
    }, 400);
    return () => clearInterval(timer);
  }
  return { history: notes.map((text, i) => ({ speaker: i % 5, text })), stream };
};
