'use strict';
var util = require('./util');
var Kind = util.Kind;

function Shape(name) {
	this.name = name;
	this.tags = [];
}
Shape.prototype = {
	kind: Kind.SQUARE,
	area: function () {
		return 0;
	},
	describe: function () {
		return util.label(this.name, 8) + ' ' + this.kind + ' ' + this.area();
	},
	tag: function (t) {
		this.tags.push(t);
		return this;
	},
};

function Circle(radius) {
	Shape.call(this, 'circle');
	this.radius = radius;
	this.kind = Kind.ROUND;
}
Circle.prototype.area = function () {
	return 3 * this.radius * this.radius;
};
util._extends(Circle, Shape);

function Rect(width, height) {
	Shape.call(this, 'rect');
	this.width = width;
	this.height = height;
}
Rect.prototype.area = function () {
	return this.width * this.height;
};
util._extends(Rect, Shape);

function Registry() {
	this.items = [];
	this.first = null;
}
Registry.prototype.add = function (shape) {
	if (this.first === null) {
		this.first = shape;
	}
	this.items.push(shape);
	return this.items.length;
};
Registry.prototype.total = function () {
	var sum = 0;
	for (var i = 0; i < this.items.length; i++) {
		sum += this.items[i].area();
	}
	return sum;
};
Registry.prototype.largest = function () {
	var best = null;
	for (var i = 0; i < this.items.length; i++) {
		var item = this.items[i];
		if (best === null || item.area() > best.area()) {
			best = item;
		}
	}
	return best;
};
Registry.prototype.count = function (kind) {
	var n = 0;
	for (var i = 0; i < this.items.length; i++) {
		if (this.items[i].kind === kind) {
			n++;
		}
	}
	return n;
};

exports.Shape = Shape;
exports.Circle = Circle;
exports.Rect = Rect;
exports.Registry = Registry;
