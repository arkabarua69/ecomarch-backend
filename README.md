# ecomarch-backend

Backend API for the Ecomarch storefront. This repository is deployable as a Node.js web service on Render.

## Render settings

- Build command: `npm install --omit=dev`
- Start command: `npm start`
- Health check path: `/`

Set the database connection, `JWT_SECRET`, `CONFIG_ENCRYPTION_KEY`, and the frontend origin values in Render's environment settings. Do not commit local `.env` files or production credentials.