import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {readFileSync} from "node:fs";

const app = readFileSync(new URL("../web/app.js", import.meta.url), "utf8");

test("Falha USB permite nova leitura sem conexão local ou download", async () => {
  const elements = {};
  const context = vm.createContext({
    document: {
      getElementById: id => elements[id] ??= {
        hidden:true, dataset:{}, classList:{toggle(){}}, style:{}, addEventListener(){},
        setAttribute(){}, removeAttribute(){}, replaceChildren(){}, selectedOptions:[]
      }
    },
    window:{isSecureContext:true}, navigator:{},
  });
  vm.runInContext(app, context);
  assert.match(elements["feedback-message"].textContent, /Chrome/);
  assert.doesNotMatch(app, /127\.0\.0\.1|ConectorUSB|loopback|sessionStorage/);
  await vm.runInContext('printer = {}; webUsb = {read:async()=>{throw Error("O navegador não conseguiu abrir a Epson.")}}; run(readCounters)',context);
  assert.equal(elements.reset.disabled,true);
  assert.equal(elements.read.disabled,false);
  assert.match(elements["feedback-message"].textContent,/Ler contadores/);
  await vm.runInContext('webUsb.read = async()=>({model:"L3250", usbOnly:true}); run(readCounters)',context);
  assert.equal(elements["device-model"].textContent,"Epson L3250");
  assert.equal(elements.reset.disabled,true);
});
