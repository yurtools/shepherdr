import { div } from 'gpui-kit';
import { v_flex, h_flex, v_virtual_list, Scrollbar } from 'gpui-base';
import { settings } from 'herdr';
import { PREVIEW, formatCount } from './core/documents.js';
// Rendering consumes a published description input only; no tokenization,
// clipping, measurement pass, or new retained state in the render callback.
export function highlighted({display,busy,error}, t, id) {
  const data=display?.data, colors={plain:t.foreground,keyword:t.ansi5,string:t.ansi2,comment:t.dim,number:t.ansi1,function:t.ansi4,type:t.ansi3,operator:t.ansi6};
  const list=`highlight-${id}-${display?.revision ?? 0}`, w=Math.min(80000,60+(data?.columns ?? 80)*8);
  const runs = line => {
    const children=[];
    for(let i=0;i<line.length;i+=2)children.push(div().flex_none().text_color(colors[line[i]]??t.foreground).child(line[i+1].replace(/ /g,'\u00a0')));
    return children;
  };
  return v_flex().flex_1().min_h(0)
    .child(div().px(10).py(4).flex_none().text_size(11).text_color(t.dim).child('Highlighted source · read only. Choose Edit to change the file.'))
    .when(busy,el=>el.child(div().p(8).text_color(t.dim).child(data ? 'Preparing highlight… Showing the previous preview.' : 'Preparing highlight… You can switch to Edit or close this file.')))
    .when(Boolean(error),el=>el.child(div().p(8).text_color(t.blocked).child(`${error}${data ? " · Showing the previous preview." : " · Choose Edit to view the source."}`)))
    .when(Boolean(data?.limited),el=>el.child(div().p(8).text_size(11).text_color(t.dim).child(`Highlight view is bounded to ${formatCount(PREVIEW.highlightChars)} characters, ${formatCount(PREVIEW.highlightLines)} lines and ${formatCount(PREVIEW.highlightLineChars)} characters per displayed line. Edit retains the full source.`)))
    .when(Boolean(data),el=>el.child(div().flex_1().min_h(0).overflow_x_scrollbar()
      .child(div().relative().size_full().min_w(w)
        .child(v_virtual_list(list,data.lines.length,20,i=>String(i),(range)=>data.lines.slice(range.start,range.end).map((line,j)=>h_flex().h(20).min_w(w).items_center().font_family(settings().font_family).text_size(12.5)
          .child(div().w(50).pr(10).flex_none().text_right().text_color(t.dim).child(String(range.start+j+1)))
          .children(runs(line))))
          .size_full())
        .child(Scrollbar.vertical(list).absolute().inset_0()))));
}
