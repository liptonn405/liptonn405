"use strict";

const header = document.querySelector(".site-header");
const progress = document.querySelector(".scroll-progress");
const navigation = Array.from(document.querySelectorAll('.site-nav a[href^="#"]'), (link) => {
    const sideLink = document.querySelector('.side-nav-links a[href="' + link.hash + '"]');
    return {
        links: [link, sideLink],
        section: document.getElementById(link.hash.slice(1)),
    };
});

let activeSection = navigation[0];
let scrollFrame;
let scrollProgress;

function updateScroll() {
    scrollFrame = undefined;
    const distance = document.documentElement.scrollHeight - window.innerHeight;
    const position = Math.max(0, window.scrollY);
    const fraction = distance > 0 ? Math.min(position / distance, 1) : 0;
    const headerBottom = header.getBoundingClientRect().bottom + 24;
    let current = navigation[0];
    for (const item of navigation) {
        if (item.section.getBoundingClientRect().top > headerBottom) break;
        current = item;
    }

    if (fraction !== scrollProgress) {
        progress.style.setProperty("--scroll-progress", fraction);
        scrollProgress = fraction;
    }

    if (current !== activeSection) {
        activeSection.links.forEach((link) => link.removeAttribute("aria-current"));
        current.links.forEach((link) => link.setAttribute("aria-current", "location"));
        activeSection = current;
        if (current.section.id === "projects") signalPortfolioActivity(current.section);
    }
}

function signalPortfolioActivity(target) {
    document.dispatchEvent(new CustomEvent("portfolio:activity", { detail: { target } }));
}

function scheduleScrollUpdate() {
    if (scrollFrame === undefined) scrollFrame = requestAnimationFrame(updateScroll);
}

window.addEventListener("scroll", scheduleScrollUpdate, { passive: true });
window.addEventListener("resize", scheduleScrollUpdate);
window.addEventListener("load", scheduleScrollUpdate);
updateScroll();

const systemStatus = document.querySelector(".system-status");
const statusText = systemStatus.querySelector(".status-text");

function updateSystemStatus() {
    systemStatus.classList.toggle("is-offline", !navigator.onLine);
    statusText.textContent = navigator.onLine ? "SYSTEM ONLINE" : "SYSTEM OFFLINE";
}

updateSystemStatus();
systemStatus.hidden = false;
window.addEventListener("online", updateSystemStatus);
window.addEventListener("offline", updateSystemStatus);

if ("IntersectionObserver" in window) {
    const observer = new IntersectionObserver((sections) => {
        for (const { target, isIntersecting } of sections) {
            if (isIntersecting) {
                target.classList.add("reveal-in");
                observer.unobserve(target);
            }
        }
    }, { threshold: 0.1 });

    document.querySelectorAll(".content-section").forEach((section) => observer.observe(section));
}

const figures = Array.from(document.querySelectorAll(".gallery-item"));
const galleryImages = figures.map((figure) => figure.querySelector("img"));
const lightbox = document.getElementById("gallery-viewer");
const lightboxImage = lightbox.querySelector(".lightbox-image");
const lightboxCaption = lightbox.querySelector(".lightbox-caption");
const lightboxCount = lightbox.querySelector(".image-count");
const lightboxPrevious = lightbox.querySelector(".lightbox-previous");
const lightboxNext = lightbox.querySelector(".lightbox-next");
let shownImages = galleryImages;
let currentImage = 0;

function showImage(index) {
    currentImage = (index + shownImages.length) % shownImages.length;
    const original = shownImages[currentImage];

    lightboxImage.src = original.src;
    lightboxImage.alt = original.alt;
    lightboxCaption.textContent = original.alt;
    lightboxCount.textContent = (currentImage + 1) + " / " + shownImages.length;
}

function openGalleryImage(image) {
    shownImages = galleryImages.includes(image) ? galleryImages : [image];
    lightboxPrevious.disabled = shownImages.length === 1;
    lightboxNext.disabled = shownImages.length === 1;
    showImage(shownImages.indexOf(image));
    signalPortfolioActivity(image);
    if (!lightbox.open) lightbox.showModal();
}

figures.forEach((link, index) => {
    link.setAttribute("aria-haspopup", "dialog");
    link.addEventListener("click", (event) => {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;

        event.preventDefault();
        openGalleryImage(galleryImages[index]);
    });
});

lightboxPrevious.addEventListener("click", () => showImage(currentImage - 1));
lightboxNext.addEventListener("click", () => showImage(currentImage + 1));
lightbox.querySelector(".lightbox-close").addEventListener("click", () => lightbox.close());
lightbox.addEventListener("close", () => {
    if (!lightbox.open) {
        lightboxImage.removeAttribute("src");
        signalPortfolioActivity(shownImages[currentImage]);
    }
});
lightbox.addEventListener("keydown", (event) => {
    if (shownImages.length > 1 && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
        event.preventDefault();
        showImage(currentImage + (event.key === "ArrowLeft" ? -1 : 1));
    }
});

const widgetRail = document.getElementById("widget-rail");
const widgetToggle = document.querySelector(".widget-toggle");

function setWidgetRail(open) {
    widgetRail.classList.toggle("is-open", open);
    widgetToggle.setAttribute("aria-expanded", String(open));
}

widgetToggle.hidden = false;
widgetToggle.addEventListener("click", () => {
    const open = !widgetRail.classList.contains("is-open");
    setWidgetRail(open);
    if (open) widgetRail.querySelector(".nova-face").focus({ preventScroll: true });
});
widgetRail.querySelectorAll(".side-nav-links a[href^='#']").forEach((link) => {
    link.addEventListener("click", () => setWidgetRail(false));
});
document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && widgetRail.classList.contains("is-open") && !document.querySelector("dialog[open]")) {
        setWidgetRail(false);
        widgetToggle.focus();
    }
});

const quickNav = document.getElementById("quick-nav");
const searchToggle = document.querySelector(".search-toggle");
const sideSearch = document.querySelector(".side-nav-search");
const sideToggle = document.querySelector(".side-nav-toggle");
const sideLinks = document.getElementById("side-nav-links");
const navSearch = document.getElementById("nav-search");
const quickItems = Array.from(quickNav.querySelectorAll(".quick-results a"));
const quickEmpty = quickNav.querySelector(".quick-empty");

function markQuickItem(selected) {
    quickItems.forEach((item) => item.classList.toggle("is-selected", item === selected));
}

function visibleQuickItems() {
    return quickItems.filter((item) => !item.parentElement.hidden);
}

function filterQuickItems() {
    const query = navSearch.value.trim().toLowerCase();
    quickItems.forEach((item) => {
        item.parentElement.hidden = !item.textContent.toLowerCase().includes(query);
    });

    const matches = visibleQuickItems();
    quickEmpty.hidden = matches.length > 0;
    markQuickItem(matches[0]);
}

function toggleQuickNav() {
    if (quickNav.open) {
        quickNav.close();
        return;
    }

    navSearch.value = "";
    filterQuickItems();
    quickNav.showModal();
    navSearch.focus();
}

searchToggle.hidden = false;
searchToggle.addEventListener("click", toggleQuickNav);
sideSearch.hidden = false;
sideSearch.addEventListener("click", toggleQuickNav);
sideToggle.hidden = false;
sideToggle.addEventListener("click", () => {
    sideLinks.hidden = !sideLinks.hidden;
    sideToggle.setAttribute("aria-expanded", String(!sideLinks.hidden));
    sideToggle.setAttribute("aria-label", sideLinks.hidden ? "Развернуть навигацию" : "Свернуть навигацию");
});
quickNav.querySelector(".quick-close").addEventListener("click", () => quickNav.close());
navSearch.addEventListener("input", filterQuickItems);
navSearch.addEventListener("focus", () => markQuickItem(visibleQuickItems()[0]));

quickItems.forEach((item) => {
    item.addEventListener("focus", () => markQuickItem(item));
    item.addEventListener("click", () => quickNav.close());
});

quickNav.addEventListener("click", (event) => {
    if (event.target !== quickNav) return;

    const { left, right, top, bottom } = quickNav.getBoundingClientRect();
    if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) {
        quickNav.close();
    }
});

quickNav.addEventListener("keydown", (event) => {
    const matches = visibleQuickItems();
    if (!matches.length || event.isComposing) return;

    if (event.key === "Enter" && event.target === navSearch) {
        event.preventDefault();
        matches[0].click();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const index = matches.indexOf(document.activeElement);
        if (event.key === "ArrowUp" && index <= 0) {
            if (index === 0) {
                navSearch.focus();
            } else {
                matches[matches.length - 1].focus();
            }
        } else {
            const next = index + (event.key === "ArrowDown" ? 1 : -1);
            (matches[next] || navSearch).focus();
        }
    }
});

document.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        if (event.repeat) return;

        if (lightbox.open) lightbox.close();
        toggleQuickNav();
    }
});
