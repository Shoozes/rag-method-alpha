RAG Method Documentation Vault Showcase static artifact

Mount this directory at /rag-method-alpha/ on a static HTTP server.
The landing page is index.html; the explorer is browser/index.html.
Serve index.html for the directory route only; unknown files must return 404.
Serve .js files as JavaScript, .css files as text/css, and .html files as text/html.
No repository checkout, Node.js runtime, node_modules, mutable data, or credentials are required at runtime.
The application stores its accepted corpus only in the current browser Worker session.
Complete first-party and shipped runtime dependency license texts are under LICENSES/.
