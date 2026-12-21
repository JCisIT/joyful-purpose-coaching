# Joyful Purpose Coaching

Astra Fox's website. Plain HTML, CSS and a little JavaScript. No framework.

## Change something

- **Page wording**: `src/pages/` (one file per page).
- **Header, footer, menu links**: `build.mjs`.
- **Colors, fonts, layout**: `site-assets/css/site.css`.
- **Photos**: `site-assets/img/`.

## Preview it

```bash
node build.mjs
```

This writes the finished site to `dist/`. Open `dist/index.html`, or serve the folder.

## How it goes live

Every push to `main` builds and publishes to GitHub Pages through `.github/workflows/deploy.yml`. Live at `www.joyfulpurposecoaching.com`; the app is at `app.joyfulpurposecoaching.com`. DNS is managed in Squarespace Domains.

## What it connects to

- **Booking**: Calendly pop-ups (`calendly.com/astrafox/...`).
- **Human Design chart reader**: embedded on `human-design.html#chart-reader` (assets under `site-assets/hd/`, built from `hd-reader`). Runs 100% client-side with `astronomy-engine` (MIT) and GeoNames place lookup (CC BY 4.0); birth details never leave the visitor's browser. Verify locally with `TMPDIR=/tmp XDG_RUNTIME_DIR=/tmp node test/verify-hd-reader.mjs`.
- **Client Login**: the Cosmic Weather app (`cosmic-weather` repo).
- **Contact form**: saves to the `contact_messages` table in the `cosmic-weather` Supabase project. Visitors can send; only admins can read.
- **Newsletter pop-up**: sends sign-ups to Astra's Brevo list through a Brevo subscription form. Paste the form's link into `BREVO_FORM` in `build.mjs`; until then the pop-up stays hidden. Shows once per visitor, then rests 30 days; the footer link opens it any time.
- **Shop**: product buttons open the Squarespace store at its built-in address (`cobalt-spinach-m52l.squarespace.com`), which keeps working after the domain moves. Replace these links before cancelling Squarespace.

## Still to do

1. Email Astra when a contact message arrives (they are only stored for now).
2. Move the shop off Squarespace (Stripe payment links).
3. Cancel the Squarespace website plan once the shop has moved (keep the domain registration).
4. Add the Brevo form link (`BREVO_FORM` in `build.mjs`) to switch on the newsletter pop-up.

`mockups/` holds the early design options and is not part of the live site.
