(function () {
  try {
    if (window.parent && window.parent.external && typeof window.parent.external.invoke === "function") {
      window.parent.external.invoke("app.ping", { nonce: "iframe" });
    }
  } catch (e) {}
  try {
    if (typeof window.__crosswebPost === "function") {
      var sep = String.fromCharCode(30);
      window.__crosswebPost("iframe1" + sep + "app.ping" + sep + btoa("{\"nonce\":\"iframe\"}"));
    }
  } catch (e) {}
})();
