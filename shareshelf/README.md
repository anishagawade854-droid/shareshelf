# ShareShelf

Share for free or resell items you no longer use. Built for UN SDG 12: Responsible Consumption and Production.

## Features
- Register and log in (passwords stored as salted scrypt hashes)
- Post items free or with a price, with an optional photo
- Search and filter by category, free or for sale
- Send a request to an item's owner
- Accept or decline requests; emails are shared only after acceptance
- Dashboard of listings and requests

## Run it
Needs Node.js 22.13 or newer.

    npm install
    npm start

Open http://localhost:3000. The SQLite database file is created on first run.

## Structure
- `server.js`: Express API and database
- `public/`: HTML, CSS and JavaScript frontend
