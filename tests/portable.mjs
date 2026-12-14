import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {readFileSync} from "node:fs";

const app = readFileSync(new URL("../conector/app.js", import.meta.url), "utf8");
for (const running of [true, false]) {
  test("Windows após falha em device.open, conector ativo = " + running, async () => {
    const elements = {};
    const events = [];
    const context = vm.createContext({
      document: {
        querySelector: () => ({content:"webusb"}),
        getElementById: id => elements[id] ??= {hidden:true, dataset:{}, classList:{toggle(){}}, style:{}, addEventListener(){}, setAttribute(){},removeAttribute(){}}
      },
      navigator:{userAgent:"Windows NT 10.0"},
      location:{hash:"",pathname:"/web/",assign:url => events.push(url)},
      AbortSignal,
      fetch: async () => {
        events.push("session");
        if (!running) throw Error("offline");
        return {status:403,json:async()=>({error:"Abra o painel pelo Conector Epson no Windows."})};
      }
    });
    vm.runInContext(app.slice(0,app.lastIndexOf("if (directUsb) {")),context);
    await vm.runInContext('webUsb = {read:async()=>{throw Error("O navegador não conseguiu abrir a Epson.")}}; readCounters()',context);
    assert.equal(elements.portable.hidden,false);
    assert.deepEqual(events, running ? ["session","http://127.0.0.1:8766/"] : ["session"]);
  });
}
