import "./aurel-gold.css";
import "./landing.css";

document.documentElement.dataset.aurelTheme = "gold";

function openGuideSection(): void {
  const section = document.getElementById(location.hash.slice(1));
  if (section instanceof HTMLDetailsElement) section.open = true;
}
openGuideSection();
window.addEventListener("hashchange", openGuideSection);
