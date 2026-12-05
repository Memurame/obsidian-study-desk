// Ersatz für das "setimmediate"-Polyfill aus jszip: Electron hat setImmediate bereits.
// Das Original erzeugt <script>-Elemente und nutzt new Function – beides meldet Obsidians Prüfung.
