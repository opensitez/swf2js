// Compiled once into the exported AVM1 movie. Coordinates within the control are
// top-left relative, while Studio places the MovieClip at the center of its bounds.
function(linkage, kind, defaults, w, h, variable, callbacks, media) {
  // Multiple instances of a symbol must own separate mutable parameter arrays and records.
  var copyValue = function(value) {
    if (value == null || typeof value != "object") return value;
    var copy = value instanceof Array ? [] : {};
    for (var key in value) copy[key] = copyValue.call(null, value[key]);
    return copy;
  };
  var component = function() {
    var c = this, params = copyValue.call(null, defaults);
    var owner = c._parent;
    var ui = {};
    var state = {dirty:true, open:false, first:0, listeners:{}, expanded:{}, nodes:[]};
    for (var prop in params) c[prop] = params[prop];
    var textControl = kind == "TextInput" || kind == "TextArea" || kind == "Label";
    var choice = kind == "ComboBox" || kind == "List" || kind == "DataGrid" || kind == "TileList" ||
      kind == "Menu" || kind == "MenuBar" || kind == "Tree" || kind == "Accordion";
    var radio = kind == "RadioButton";
    var click = kind == "Button" || kind == "CheckBox" || radio;
    var scroll = kind == "ScrollBar";
    var progress = kind == "ProgressBar";
    var date = kind == "DateField" || kind == "DateChooser";
    var paths = variable.split(":").join(".").split("/");
    var parts = paths.join(".").split(".");
    var key = parts.pop();
    var bound = owner;
    for (var j = 0; j < parts.length; ++j) {
      if (parts[j] == "_root") bound = c._root;
      else if (parts[j] != "") bound = bound[parts[j]];
    };
    ui.itemLabel = function(item) {
      if (typeof item != "object") return String(item);
      if (item.label != undefined) return String(item.label);
      if (item.name != undefined) return String(item.name);
      return String(item.data);
    };
    ui.xmlItems = function(nodes) {
      var rows = [];
      for (var i = 0; i < nodes.length; ++i) {
        var node = nodes[i];
        if (node.nodeType == 1) rows.push({label:node.attributes.label != undefined ? node.attributes.label : node.nodeName,
          data:node.attributes.data, children:ui.xmlItems(node.childNodes)});
      }
      return rows;
    };
    ui.items = function() {
      var source = c.dataProvider;
      if (typeof source == "string") {
        if (source != state.xml) {
          state.xml = source;
          var doc = new XML(source);
          state.xmlRows = ui.xmlItems(doc.firstChild.childNodes);
        }
        return state.xmlRows;
      }
      if (source.length > 0) return source;
      return c.labels || [];
    };
    ui.flatten = function(rows, result, level, display) {
      for (var i = 0; i < rows.length; ++i) {
        var item = rows[i], index = result.length;
        var children = item.children || item.items;
        result.push({item:item, level:level, show:display, index:index, children:children});
        if (children.length) ui.flatten(children, result, level+1, display && state.expanded[index]);
      }
    };
    ui.choices = function() {
      var result = [];
      ui.flatten(ui.items(), result, 0, true);
      return result;
    };
    ui.dataAt = function(rows, index) {
      if (index < 0 || index >= rows.length) return undefined;
      var item = rows[index].item;
      if (c.data[index] != undefined) return c.data[index];
      if (item.data != undefined) return item.data;
      return item;
    };
    c.getValue = function() {
      if (radio) return owner[c.groupName].selectedData;
      if (click) return c.selected;
      if (textControl) return c.text;
      if (choice) return c.selectedIndex < 0 && c.editable ? state.custom : ui.dataAt(ui.choices(), c.selectedIndex);
      if (scroll || kind == "ScrollPane") return c.scrollPosition;
      if (progress) return c.percentComplete;
      if (date) return c.selectedDate;
      if (kind == "ColorPicker") return c.selectedColor;
      if (kind == "Loader") return c.percentLoaded;
      return c.value;
    };
    c.setValue = function(value) {
      if (radio) owner[c.groupName].selectedData = value;
      else if (click) c.selected = Boolean(value);
      else if (textControl) c.text = String(value);
      else if (choice) {
        var rows = ui.choices();
        c.selectedIndex = -1;
        for (var i = 0; i < rows.length; ++i) if (ui.dataAt(rows, i) == value) { c.selectedIndex = i; break; }
        if (c.selectedIndex < 0 && c.editable) state.custom = value;
      } else if (scroll || kind == "ScrollPane") c.scrollPosition = Number(value);
      else if (progress) c.percentComplete = Number(value);
      else if (date) c.selectedDate = String(value);
      else if (kind == "ColorPicker") c.selectedColor = Number(value);
      else if (kind == "Loader") c.percentLoaded = Number(value);
      else c.value = Number(value);
      state.dirty = true;
    };
    if (choice) {
      c.addProperty("value", function() { return c.getValue(); }, function(v) { c.setValue(v); });
      c.addProperty("selectedItem", function() { return ui.choices()[c.selectedIndex].item; }, null);
    };
    if (radio) {
      var group = owner[c.groupName];
      if (group == undefined) {
        group = {};
        group.addProperty("selectedData", function() {
          for (var key in owner) {
            var obj = owner[key];
            if (obj.groupName == c.groupName && obj.selected) return obj.data;
          }
        }, function(value) {
          for (var key in owner) {
            var obj = owner[key];
            if (obj.groupName == c.groupName) obj.selected = obj.data == value;
          }
        });
        owner[c.groupName] = group;
      }
      c.addProperty("selectedData", function() { return owner[c.groupName].selectedData; },
        function(v) { owner[c.groupName].selectedData = v; });
    };
    c.addEventListener = function(type, fn) {
      var list = state.listeners[type];
      if (!list) { list = []; state.listeners[type] = list; }
      for (var i = 0; i < list.length; ++i) if (list[i] == fn) return;
      list.push(fn);
    };
    c.removeEventListener = function(type, fn) {
      var list = state.listeners[type];
      for (var i = list.length-1; i >= 0; --i) if (list[i] == fn) list.splice(i, 1);
    };
    ui.fire = function(type) {
      if (!c.enabled || !c.visible) return;
      if (key.length > 0 && bound != undefined) { state.bound = c.getValue(); bound[key] = state.bound; }
      var listeners = state.listeners[type];
      if (listeners) listeners = listeners.slice();
      var event = {type:type, target:c};
      for (var i = 0; i < listeners.length; ++i) {
        var listener = listeners[i];
        if (typeof listener == "function") listener.call(c, event);
        else listener[type](event);
      }
      var actions = callbacks[type];
      for (var i = 0; i < actions.length; ++i) owner[actions[i]]();
      state.dirty = true;
    }

    var layer = c.createEmptyMovieClip("__surface", 1);
    layer._x = -w/2; layer._y = -h/2;
    var next;
    ui.child = function() {
      var depth = ++next;
      var clip = state.nodes[depth];
      if (!clip) {
        clip = layer.createEmptyMovieClip("part"+depth, depth);
        state.nodes[depth] = clip;
      }
      clip._visible = true;
      clip.clear();
      clip._x = 0; clip._y = 0;
      clip.tf._visible = false;
      clip.pic._visible = false;
      clip.pic.setMask(null);
      delete clip.onRelease;
      delete clip.onPress;
      delete clip.onMouseMove;
      delete clip.onReleaseOutside;
      return clip;
    };
    ui.box = function(clip, x, y, width, height, color, outline) {
      if (width <= 0 || height <= 0) return;
      if (outline) clip.lineStyle(1, 0x87919a, 100); else clip.lineStyle();
      clip.beginFill(color, 100);
      clip.moveTo(x,y); clip.lineTo(x+width,y); clip.lineTo(x+width,y+height);
      clip.lineTo(x,y+height); clip.lineTo(x,y);
      clip.endFill();
    };
    ui.field = function(clip, x, y, width, height, text, editable, align, html) {
      if (!clip.tf) clip.createTextField("tf", 1, x, y, width, height);
      var tf = clip.tf;
      tf._visible = true; tf._x = x; tf._y = y; tf._width = Math.max(1,width); tf._height = Math.max(1,height);
      var fmt = new TextFormat();
      fmt.font = "_sans"; fmt.size = Math.min(13, Math.max(8,height-3));
      fmt.color = c.enabled ? 0x20252a : 0x777777; fmt.align = align;
      tf.setNewTextFormat(fmt);
      tf.type = editable && c.enabled ? "input" : "dynamic";
      tf.selectable = editable && c.enabled;
      tf.multiline = kind == "TextArea";
      tf.wordWrap = kind == "TextArea" && c.wordWrap;
      tf.password = c.password == true;
      tf.maxChars = c.maxChars || 0;
      if (c.restrict != undefined) tf.restrict = c.restrict.length ? c.restrict : null;
      tf.html = html == true;
      text = String(text == undefined ? "" : text);
      if (html) { if (tf.htmlText != text) tf.htmlText = text; }
      else if (tf.text != text) tf.text = text;
      tf.setTextFormat(fmt);
      return tf;
    };
    ui.button = function(x, y, width, height, caption, action, selected) {
      var clip = ui.child();
      ui.box(clip,x,y,width,height,selected ? 0xb8d7fc : 0xe8ecef,true);
      ui.field(clip,x+1,y+Math.max(0,(height-18)/2),width-2,Math.min(height,18),caption,false,"center",false);
      if (action && c.enabled) clip.onRelease = action;
      return clip;
    };
    ui.image = function(path, x, y, width, height, fit) {
      if (!media[path]) return false;
      var holder = ui.child();
      if (holder.assetName != path || !holder.pic) {
        holder.pic.removeMovieClip();
        holder.attachMovie(media[path],"pic",2);
        holder.assetName = path;
      }
      var pic = holder.pic;
      pic._visible = true;
      pic._xscale = pic._yscale = 100;
      var ratio = fit ? Math.min(width/pic._width,height/pic._height) : 1;
      pic._xscale = pic._yscale = 100*ratio;
      pic._x = x + (fit ? (width-pic._width)/2 : 0);
      pic._y = y + (fit ? (height-pic._height)/2 : 0);
      return pic;
    };
    ui.pan = function(dx, dy) {
      c.horizontalScrollPosition += dx;
      c.scrollPosition += dy;
      ui.draw();
      ui.fire("scroll");
    };
    ui.choose = function(index) {
      var rows = ui.choices();
      c.selectedIndex = index;
      if (kind == "List" && c.multipleSelection && Key.isDown(Key.CONTROL)) {
        var indices = c.selectedIndices.slice();
        var at = -1;
        for (var i = 0; i < indices.length; ++i) if (indices[i] == index) at = i;
        if (at >= 0) indices.splice(at,1); else indices.push(index);
        c.selectedIndices = indices;
      } else c.selectedIndices = [index];
      if (rows[index].children.length) state.expanded[index] = !state.expanded[index];
      if (kind == "ComboBox") state.open = false;
      ui.fire("change"); ui.draw();
    };
    ui.step = function(delta) {
      c.value = Math.min(c.maximum,Math.max(c.minimum,Number(c.value)+delta*c.stepSize));
      ui.fire("change"); ui.draw();
    };
    ui.range = function(scrollEvent, vertical) {
      var min = scrollEvent ? c.minScrollPosition : c.minimum;
      var max = scrollEvent ? c.maxScrollPosition : c.maximum;
      var value = scrollEvent ? c.scrollPosition : c.value;
      var pos = Math.min(1,Math.max(0,(value-min)/(max-min || 1)));
      var clip = ui.child();
      ui.box(clip,0,0,w,h,0xe8ecef,true);
      if (vertical) ui.box(clip,2,(scrollEvent ? pos : 1-pos)*(h-12),w-4,12,0x447fc0,false);
      else ui.box(clip,pos*(w-12),2,12,h-4,0x447fc0,false);
      function update() {
        var fraction = vertical ? (scrollEvent ? layer._ymouse/h : 1-layer._ymouse/h) : layer._xmouse/w;
        var step = c.snapInterval || 1;
        var v = Math.min(max,Math.max(min,min+step*Math.round(fraction*(max-min)/step)));
        if (v == (scrollEvent ? c.scrollPosition : c.value)) return;
        if (scrollEvent) {
          c.scrollPosition = v;
          var target = owner[c.scrollTargetName];
          if (target) { if (c.horizontal) target.hscroll = v; else target.scroll = v; }
        } else c.value = v;
        ui.fire(scrollEvent ? "scroll" : "change");
        ui.draw();
      }
      if (c.enabled) {
        clip.onPress = function() { state.drag = update; update(); };
        clip.onMouseMove = function() { if (state.drag) state.drag(); };
        clip.onReleaseOutside = clip.onRelease = function() { state.drag = undefined; };
      }
    };
    ui.rowButton = function(index,label,x,y,width,height) {
      var on = c.selectedIndex == index;
      if (kind == "List" && c.multipleSelection) {
        on = false;
        for (var i = 0; i < c.selectedIndices.length; ++i) if (c.selectedIndices[i] == index) on = true;
      }
      ui.button(x,y,width,height,label,function(){ui.choose(index);},on);
    };
    ui.rows = function(top,height) {
      var all = ui.choices(), shown = [];
      for (var i = 0; i < all.length; ++i) if (all[i].show) shown.push(all[i]);
      var rh = Math.max(12,c.rowHeight || 19);
      var cols = kind == "TileList" ? Math.max(1,Math.floor(w/58)) : kind == "MenuBar" ? Math.max(1,all.length) : 1;
      if (kind == "DataGrid") {
        var header = [];
        for (var col = 0; col < c.columns.length; ++col) header.push(c.columns[col].headerText != undefined ? c.columns[col].headerText : c.columns[col].dataField != undefined ? c.columns[col].dataField : c.columns[col]);
        ui.button(0,top,w,rh,header.join("     "),null,false);
        top += rh; height -= rh;
      }
      var count = Math.max(1,Math.floor(height/rh))*cols;
      var scrollWidth = shown.length > count ? 16 : 0;
      state.first = Math.min(Math.max(0,state.first),Math.max(0,shown.length-count));
      var width = (w-scrollWidth)/cols;
      for (var n = 0; n < count && state.first+n < shown.length; ++n) {
        var row = shown[state.first+n], item = row.item;
        var label = ui.itemLabel(item);
        if (kind == "DataGrid") {
          var cells = [];
          for (var k = 0; k < c.columns.length; ++k) cells.push(item[c.columns[k].dataField != undefined ? c.columns[k].dataField : c.columns[k]]);
          label = cells.join("     ");
        }
        if (row.children.length) label = (state.expanded[row.index] ? "− " : "+ ") + label;
        ui.rowButton(row.index,label,(n%cols)*width,top+Math.floor(n/cols)*rh,width,rh);
      }
      if (scrollWidth) {
        ui.button(w-16,top,16,Math.min(18,height/2),"↑",function(){state.first--;ui.draw();},false);
        ui.button(w-16,top+height-Math.min(18,height/2),16,Math.min(18,height/2),"↓",function(){state.first++;ui.draw();},false);
      }
    };
    ui.two = function(n) { return n < 10 ? "0"+n : String(n); }
    ui.calendar = function(top,height) {
      if (state.month == undefined) {
        var bits = c.selectedDate.split("-");
        var now = bits.length == 3 ? new Date(Number(bits[0]),Number(bits[1])-1,1) : new Date();
        state.month = new Date(now.getFullYear(),now.getMonth(),1);
      }
      var month = state.month;
      var year = month.getFullYear(), m = month.getMonth();
      var cw = w/7, rh = height/8, first = c.firstDayOfWeek || 0;
      var off = (month.getDay()-first+7)%7;
      ui.button(0,top,cw,rh,"‹",function(){state.month=new Date(year,m-1,1);ui.draw();},false);
      ui.button(cw,top,cw*5,rh,year+"-"+ui.two(m+1),null,false);
      ui.button(cw*6,top,cw,rh,"›",function(){state.month=new Date(year,m+1,1);ui.draw();},false);
      for (var d = 0; d < 7; ++d) ui.button(cw*d,top+rh,cw,rh,c.dayNames[(first+d)%7],null,false);
      function dayButton(d) {
        var cell = off+d-1;
        var s = year+"-"+ui.two(m+1)+"-"+ui.two(d);
        ui.button(cw*(cell%7),top+rh*(2+Math.floor(cell/7)),cw,rh,d,function(){
          c.selectedDate=s; state.open=false; ui.fire("change"); ui.draw();
        },s == c.selectedDate);
      }
      for (var d = 1; d <= new Date(year,m+1,0).getDate(); ++d) dayButton(d);
    };
    ui.toggle = function() { state.open = !state.open; ui.draw(); }
    ui.draw = function() {
      state.dirty = false;
      next=0;
      c._visible = c.visible;
      var base = ui.child();
      ui.box(base,0,0,w,h,0xffffff,true);
      if (click) {
        var cap = c.label;
        if (kind == "CheckBox" || radio) {
          var mark = radio ? (c.selected ? "(*)" : "( )") : (c.selected ? "[x]" : "[ ]");
          if (c.labelPlacement == "left") cap = cap+" "+mark;
          else cap = mark+" "+cap;
        }
        var face = ui.button(0,0,w,h,cap,function(){
          if (radio) owner[c.groupName].selectedData = c.data;
          else if (kind == "CheckBox" || c.toggle) c.selected = !c.selected;
          ui.fire("click"); ui.draw();
        },c.selected);
        if (kind == "Button" && media[c.icon]) {
          var vert = c.labelPlacement == "top" || c.labelPlacement == "bottom";
          var side = vert ? Math.max(1,h-19) : Math.min(h-4,w/3);
          var imageX = vert ? (w-side)/2 : c.labelPlacement == "left" ? w-side-2 : 2;
          var imageY = c.labelPlacement == "top" ? 18 : 2;
          ui.image(c.icon,imageX,imageY,side,side,true);
          if (vert) face.tf._y = c.labelPlacement == "top" ? 0 : h-18;
          else { face.tf._width=w-side-4; face.tf._x=c.labelPlacement == "left" ? 1 : side+3; }
        }
      } else if (textControl) {
        var tf = ui.field(base,2,kind=="TextArea"?1:Math.max(0,(h-19)/2),w-4,h-2,c.text,kind!="Label" && c.editable,"left",c.html);
        tf.onChanged = function() { c.text = c.html ? tf.htmlText : tf.text; ui.fire("change"); };
        if (kind == "TextInput") tf.onSetFocus = function() { state.focused=true; };
        tf.onKillFocus = function() { state.focused=false; };
        if (kind == "TextArea") {
          state.field = tf;
          if (!state.scrollField) {
            c.addProperty("scroll", function(){return state.field.scroll;}, function(v){state.field.scroll=v;});
            c.addProperty("hscroll", function(){return state.field.hscroll;}, function(v){state.field.hscroll=v;});
            state.scrollField = true;
          }
        }
        if (kind == "Label") tf.autoSize = c.autoSize ? "left" : "none";
      } else if (kind == "ComboBox") {
        var selected = ui.choices()[c.selectedIndex];
        var caption = selected ? ui.itemLabel(selected.item) : state.custom == undefined ? "" : state.custom;
        if (c.editable) {
          var tf = ui.field(base,2,2,w-21,h-3,caption,true,"left",false);
          tf.onChanged = function() { c.setValue(tf.text); ui.fire("change"); };
          ui.button(w-20,0,20,h,"▾",ui.toggle,false);
        } else ui.button(0,0,w,h,caption+"  ▾",ui.toggle,false);
        if (state.open) ui.rows(h,Math.max(1,Math.min(ui.items().length,c.rowCount))*19);
      } else if (choice) ui.rows(0,h);
      else if (kind == "NumericStepper") {
        ui.field(base,3,Math.max(0,(h-18)/2),w-24,h-2,c.value,false,"left",false);
        ui.button(w-22,0,22,h/2,"+",function(){ui.step(1);},false);
        ui.button(w-22,h/2,22,h/2,"−",function(){ui.step(-1);},false);
      } else if (scroll || kind=="Slider") ui.range(scroll,scroll ? !c.horizontal : c.direction=="vertical");
      else if (progress) {
        var amount = Math.min(100,Math.max(0,c.percentComplete))*w/100;
        ui.box(base,c.direction=="left"?w-amount:0,1,amount,h-2,0x70a2d6,false);
        var label = String(c.label).split("%3").join(String(c.percentComplete)).split("%%").join("%");
        ui.field(base,1,Math.max(0,(h-18)/2),w-2,18,label,false,"center",false);
      } else if (date) {
        if (kind == "DateField") {
          ui.button(0,0,w,h,(c.selectedDate.length ? c.selectedDate : "Choose date")+"  ▾",ui.toggle,false);
          if (state.open) ui.calendar(h,160);
        } else ui.calendar(0,h);
      } else if (kind == "ColorPicker") {
        ui.box(base,2,2,w-4,h-4,c.selectedColor,false);
        if (c.enabled) base.onRelease = ui.toggle;
        // Enter any 24-bit RGB value, including values outside a preset palette.
        if (state.open) {
          var hex = c.selectedColor.toString(16);
          while(hex.length<6) hex="0"+hex;
          var tf = ui.field(ui.child(),0,h,64,20,hex,true,"left",false);
          tf.background=true; tf.backgroundColor=0xffffff; tf.maxChars=6; tf.restrict="0-9a-fA-F";
          ui.button(64,h,30,20,"OK",function(){
            if(tf.text.length==6){c.selectedColor=parseInt(tf.text,16);state.open=false;ui.fire("change");ui.draw();}
          },false);
        }
      } else {
        var top=0;
        if(kind=="Alert" || kind=="Window"){
          ui.button(0,0,w,20,c.title,function(){ui.fire("click");},false);
          if(c.closeButton) ui.button(w-20,0,20,20,"×",function(){ui.fire("close");c.visible=false;ui.draw();},false);
          top=21;
        }
        if(kind!="Loader" || c.autoLoad){
          var pic = ui.image(c.contentPath, 0, top, w, h-top, kind == "Loader" && c.scaleContent);
          if (!pic && c.text.length > 0) ui.field(base, 2, top, w-4, h-top, c.text, false, "left", false);
          if (kind == "Loader" && pic && !c.percentLoaded) { c.percentLoaded = 100; state.loaded = true; }
          if (pic) {
            var mask = ui.child();
            ui.box(mask, 0, top, w, h-top, 0, false);
            pic.setMask(mask);
            if (kind == "ScrollPane") {
              var maxX = Math.max(0, pic._width-w);
              var maxY = Math.max(0, pic._height-h+top);
              c.scrollPosition = Math.min(maxY, Math.max(0, c.scrollPosition));
              c.horizontalScrollPosition = Math.min(maxX, Math.max(0, c.horizontalScrollPosition));
              pic._x = -c.horizontalScrollPosition;
              pic._y = top-c.scrollPosition;
              if (c.vScrollPolicy == "on" || (c.vScrollPolicy != "off" && maxY > 0)) {
                ui.button(w-16, top, 16, 18, "↑", function(){ui.pan(0,-16);}, false);
                ui.button(w-16, h-18, 16, 18, "↓", function(){ui.pan(0,16);}, false);
              }
              if (c.hScrollPolicy == "on" || (c.hScrollPolicy != "off" && maxX > 0)) {
                ui.button(0, h-18, 16, 18, "‹", function(){ui.pan(-16,0);}, false);
                ui.button(w-32, h-18, 16, 18, "›", function(){ui.pan(16,0);}, false);
              }
            }
          }
        }
        if (kind == "Alert") ui.button(w/2-25, h-23, 50, 22, "OK", function() {
          ui.fire("click"); ui.fire("close"); c.visible=false; ui.draw();
        }, false);
      }
      for(var i=next+1;i<state.nodes.length;++i) state.nodes[i]._visible=false;
    };
    ui.sync = function() {
      if (key.length > 0 && bound != undefined) {
        if (bound[key] != undefined && bound[key] !== state.bound) c.setValue(bound[key]);
        state.bound = c.getValue(); bound[key] = state.bound;
      }
      if (date && previous.selectedDate != c.selectedDate) state.month = undefined;
      if (progress && c.source.length > 0 && c.mode != "manual") {
        var source = owner[c.source];
        if(source.percentLoaded != undefined) c.percentComplete=source.percentLoaded;
        else if(source.getBytesTotal()>0) c.percentComplete=100*source.getBytesLoaded()/source.getBytesTotal();
      }
      if (progress && state.percent != c.percentComplete) {
        if(state.percent != undefined){ ui.fire("progress"); if(c.percentComplete>=100) ui.fire("complete"); }
        state.percent=c.percentComplete;
      }
      if(state.loaded){state.loaded=false;ui.fire("complete");}
      for (var prop in params) {
        var value = c[prop];
        if (typeof value == "object") value = String(value);
        if (value !== previous[prop]) { previous[prop]=value; state.dirty=true; }
      }
      if (state.dirty) ui.draw();
    };
    var previous={};
    if(kind=="Loader") c.percentLoaded=0;
    if (kind == "ScrollPane") {
      c.scrollPosition = 0;
      c.horizontalScrollPosition = 0;
      c.addProperty("verticalScrollPosition", function(){return c.scrollPosition;}, function(v){c.scrollPosition=v;state.dirty=true;});
    }
    if (key.length > 0 && bound != undefined && bound[key] != undefined) c.setValue(bound[key]);
    if(radio && c.selected) owner[c.groupName].selectedData = c.data;
    c.onEnterFrame = ui.sync;
    if(kind=="TextInput"){
      var listener={};
      listener.onKeyDown=function(){if(state.focused && Key.getCode()==13) ui.fire("enter");};
      Key.addListener(listener);
      c.onUnload=function(){Key.removeListener(listener);};
    };
    ui.sync();
  };
  component.prototype = new MovieClip();
  Object.registerClass(linkage, component);
}
