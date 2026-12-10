'use strict';

var Kind = Object.freeze({ ROUND: 'round', SQUARE: 'square' });

function label(text, width) {
	var out = text;
	while (out.length < width) {
		out = out + '.';
	}
	return out;
}

function copy(src, dest) {
	for (var p in src) {
		if (Object.prototype.hasOwnProperty.call(src, p)) {
			dest[p] = src[p];
		}
	}
}

// The surrogate-constructor inheritance helper used by older packages (xmldom has the same).
function _extends(Class, Super) {
	var pt = Class.prototype;
	if (!(pt instanceof Super)) {
		function t() {}
		t.prototype = Super.prototype;
		t = new t();
		copy(pt, t);
		Class.prototype = pt = t;
	}
	if (pt.constructor != Class) {
		pt.constructor = Class;
	}
}

exports.Kind = Kind;
exports.label = label;
exports._extends = _extends;
