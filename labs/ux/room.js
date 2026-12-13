const $ = (id) => document.getElementById(id);
const names = ["Leila", "Omar", "Adam", "Nour", "Yasmin"];
const roles = ["Interviewer", "Director", "Writer", "Critic", "Editor"];
const mode =
  ["editorial", "precision", "living"].find((m) => location.hash === `#${m}`) || "living";
document.body.className = mode;
document.querySelector(`a[href="#${mode}"]`).setAttribute("aria-current", "page");
window.onhashchange = () => location.reload();
$("reset").onclick = () => {
  location.reload();
};
function avatar(i) {
  const el = document.createElement("span");
  el.className = `avatar a${i}`;
  el.textContent = names[i][0];
  el.setAttribute("aria-hidden", "true");
  return el;
}
for (const [i, role] of roles.entries()) {
  const row = document.createElement("div");
  row.className = "speaker";
  row.innerHTML = `<b>${names[i]}</b><span>${role}</span>`;
  row.prepend(avatar(i));
  $("people").append(row);
  $("recipient").add(new Option(`@${role}`, role, i === 2, i === 2));
}
const feed = $("feed");
function post(i, text) {
  const row = document.createElement("article");
  row.innerHTML = `<div><b>${names[i] || "You"}</b> <small>${roles[i] || "Creator"}</small><p class="speech" dir='auto'></p></div>`;
  if (names[i]) row.prepend(avatar(i));
  const line = row.querySelector("p");
  line.textContent = text;
  feed.append(row);
  return line;
}
const scenario = window.createScenario();
for (const { speaker, text } of scenario.history) post(speaker, text);
const follow = () => feed.scrollHeight - feed.scrollTop - feed.clientHeight < 35;
function bottom() {
  feed.scrollTop = feed.scrollHeight;
  $("latest").hidden = true;
}
$("latest").onclick = bottom;
feed.onscroll = () => {
  $("latest").hidden = follow();
};
requestAnimationFrame(bottom);
let cancelStream;
const tell = (text) => {
  $("notice").textContent = text;
};
function stop() {
  cancelStream();
  cancelStream = null;
  $("start").textContent = "Start debate";
  tell("Interrupted · partial text retained");
}
$("start").onclick = () => {
  if (cancelStream) return stop();
  const pinned = follow();
  const line = post(2, "");
  $("start").textContent = "Stop";
  tell("Writer · scripted stream");
  if (pinned) bottom();
  cancelStream = scenario.stream({
    onText(text) {
      const pinned = follow();
      line.textContent += text;
      if (pinned) bottom();
      else $("latest").hidden = false;
    },
    onEnd(reply) {
      const pinned = follow();
      cancelStream = null;
      $("start").textContent = "Start debate";
      post(3, reply);
      tell("Round complete");
      if (pinned) bottom();
    },
  });
};
const form = document.querySelector("form");
const input = form.querySelector("textarea");
form.onsubmit = (e) => {
  e.preventDefault();
  const text = input.value.trim();
  if (offline || !text) return;
  if (cancelStream) stop();
  post(5, `${$("recipient").value} · ${text}`);
  input.value = "";
  tell("Direction recorded · scripted study only");
  bottom();
};
input.onkeydown = (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    form.requestSubmit();
  }
};
let offline = false;
$("connection").onclick = () => {
  if (cancelStream) stop();
  offline = !offline;
  $("connection").textContent = offline ? "Reconnect" : "Simulate disconnect";
  $("start").disabled = offline;
  form.querySelector("button").disabled = offline;
  document.querySelectorAll("[data-show]").forEach((b) => {
    b.disabled = offline;
  });
  tell(offline ? "Offline · work on hold" : "Recovered · waiting for your direction");
};
const modal = document.querySelector("dialog");
$("close").onclick = () => modal.close();
function decision(title, text, action, commit) {
  $("details").innerHTML = `<h2 id="decision-title">${title}</h2><p class="reason">${text}</p>`;
  if (action) {
    const button = document.createElement("button");
    button.className = "primary";
    button.id = "accept";
    button.textContent = action;
    button.onclick = () => {
      commit();
      modal.close();
    };
    $("details").append(button);
  }
  modal.showModal();
}
document.querySelectorAll("[data-show]").forEach((b) => {
  b.onclick = () => {
    switch (b.dataset.show) {
      case "why":
        decision(
          "Why one word?",
          "Nour noticed the first draft explained the wait twice. Adam kept the single word “أمي” (my mother), so the bakery lights can tell us the rest. Yasmin moved it to the middle in v5.",
        );
        break;
      case "conflict":
        decision(
          "Opening · conflict",
          "Adam proposed “Everyone went home except the driver” against v4. You changed that opening in v5. Your current line begins “At 11:58”. The old suggestion cannot replace it.",
          "Keep my edit",
          () => {
            b.hidden = true;
            tell("Older proposal dismissed");
          },
        );
        break;
      case "ending": {
        decision(
          "Ending · proposed change",
          "Across the street, a woman in a blue coat locks the bakery. The bus doors slide open.",
          "Accept ending",
          () => {
            $("ending").textContent = $("details").querySelector("p").textContent;
            $("revision").textContent = "Draft · v6";
            $("draftTab").textContent = "Script · v6";
            b.parentElement.hidden = true;
            tell("Ending accepted for this study");
          },
        );
        const reject = document.createElement("button");
        reject.textContent = "Keep original";
        reject.onclick = () => {
          b.parentElement.hidden = true;
          modal.close();
          tell("Original ending kept");
        };
        $("details").append(reject);
        break;
      }
    }
  };
});
window.mountLayout({
  mode,
  $,
  workspace: $("workspace"),
  project: document.querySelector("aside"),
  room: document.querySelector(".room"),
  draft: document.querySelector(".draft"),
  tabs: document.querySelector(".tabs"),
});
