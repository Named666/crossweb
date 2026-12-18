(function () {
  var status = document.getElementById("status");
  var pending = {};
  function finish(text, ok) {
    status.textContent = text;
    document.title = ok ? "crossweb-frame-ok" : "crossweb-frame-fail";
  }
  if (!window.external || window.external.__bridgeInstalled !== true || window.external.__bridgeEpoch !== 1) {
    finish("Bridge missing in the primary document.", false);
    return;
  }
  window.external.onMessage = function (id, result) {
    var done = pending[id];
    if (done) {
      delete pending[id];
      done(result);
    }
  };
  function invoke(cmd, payload) {
    return new Promise(function (resolve, reject) {
      var id = window.external.invoke(cmd, payload);
      if (!id) {
        resolve({ ok: false, error: "permission denied" });
        return;
      }
      pending[id] = resolve;
      setTimeout(function () {
        if (pending[id]) {
          delete pending[id];
          reject(new Error("timeout"));
        }
      }, 5000);
    });
  }
  function run() {
    setTimeout(function () {
    invoke("app.ping", { nonce: "ready1" }).then(function (ping) {
      var pingOk = ping && ping.ok === true && ping.pong === "ready1";
      finish(pingOk ? "Primary frame ping ok." : "Primary frame ping failed.", pingOk);
    }).catch(function () {
      finish("Primary frame call failed.", false);
    });
    }, 100);
  }
  var child = document.getElementById("child");
  if (child.contentDocument && child.contentDocument.readyState === "complete") run();
  else child.addEventListener("load", run);
})();
