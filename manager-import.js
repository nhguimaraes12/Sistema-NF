(function(root){
const norm=v=>String(v??"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().trim();
function mapping(headers){const result={};for(const [key,re] of Object.entries({region:/regiao/,company:/empresa|razao|prestador/,notes:/nota|\bnf\b|numeros?/,amount:/reembolso|^valor$|valor a pagar/,total:/total emitido|total.*nota|valor base/,paid:/^pg$|pago|situacao|status/})){const i=headers.findIndex(h=>re.test(norm(h)));result[key]=i<0?"":String(i);}return result;}
function signature(row){return JSON.stringify([norm(row.region),norm(row.company),row.notes.map(n=>String(n.number).replace(/^0+(?=\d)/,"")).sort()]);}
function parse(rows,header,map,money,assumePaid=false){
 for(const key of ["region","company","notes","amount"])if(map[key]===""||map[key]==null)throw Error("Selecione a coluna de "+({region:"região",company:"empresa",notes:"números de NF",amount:"valor do reembolso"}[key]));
 const used=Object.values(map).filter(v=>v!==""&&v!=null);if(new Set(used.map(String)).size!==used.length)throw Error("Cada campo deve usar uma coluna diferente.");
 const result=[],seen=new Set();let sum=0;
 for(let i=header+1;i<rows.length;i++){const row=rows[i];if(!row.some(v=>String(v??"").trim()))continue;
 try{
 const region=String(row[Number(map.region)]??"").trim(),company=String(row[Number(map.company)]??"").trim();
 if(!region||!company)throw Error("Região e empresa são obrigatórias.");
 const raw=row[Number(map.notes)];if(typeof raw==="number"&&!Number.isSafeInteger(raw))throw Error("Número de NF inválido.");
 const numbers=String(raw??"").trim().split(/[\s,;\/|]+/).filter(Boolean);if(!numbers.length||numbers.some(n=>!/^\d+$/.test(n)))throw Error("Use números de NF separados por espaço, vírgula, ponto e vírgula ou barra.");
 if(new Set(numbers.map(n=>n.replace(/^0+(?=\d)/,""))).size!==numbers.length)throw Error("Número de NF repetido.");
 const reimbursement=money(row[Number(map.amount)]),issued=map.total===""||map.total==null?null:money(row[Number(map.total)]);
 if(!Number.isSafeInteger(reimbursement)||reimbursement<=0)throw Error("Informe um valor de reembolso positivo.");if(issued!==null&&(!Number.isSafeInteger(issued)||issued<0))throw Error("Total emitido inválido.");
 const status=map.paid===""||map.paid==null?"":norm(row[Number(map.paid)]);
 const yes=["pago","paga","sim","s","1","true","x","pago integral"],no=["","nao","n","0","false","nao pago","nao paga","pendente","a pagar"];if(!yes.includes(status)&&!no.includes(status))throw Error("Situação de pagamento não reconhecida.");
 const paid=assumePaid||yes.includes(status);
 const item={paid,region,company,notes:numbers.map(number=>({number,region})),reimbursement,issued};
 const key=signature(item);if(seen.has(key))throw Error("Empresa e notas repetidas na planilha.");seen.add(key);result.push(item);sum+=reimbursement;
 }catch(error){throw Error("Linha "+(i+1)+": "+error.message);}
 }
 if(!result.length)throw Error("Nenhum lançamento encontrado.");if(result.length>3000)throw Error("Importe no máximo 3.000 linhas por vez.");if(!Number.isSafeInteger(sum))throw Error("Total fora do limite.");return result;
}
function validate(state,month,hash,rows){
 if(!/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(month))throw Error("Selecione o mês.");
 if(state.events.some(e=>e.action==="Planilha do gerente importada"&&e.detail?.month===month&&e.detail?.hash===hash))throw Error("Esta planilha já foi importada neste mês.");
 const existing=new Set(root.NFReimbursements.managerRows(state,month).map(signature));
 for(const row of rows){if(existing.has(signature(row)))throw Error("Já existe no relatório: "+row.company+" com estas notas.");}
}
root.NFManagerImport={mapping,signature,parse,validate};
})(globalThis);