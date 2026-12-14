impl self::__tsr_dyn::Value {
    /// IsLooselyEqual for the plain data model. Arrays, objects and built-in
    /// functions produce a string when compared with a non-nullish primitive.
    pub fn loose_equals(&self, other: &Self) -> ::core::result::Result<bool, self::__tsr_error::Error> {
        if self.is_nullish() || other.is_nullish() {
            return Ok(self.is_nullish() && other.is_nullish());
        }
        let left = self.type_of();
        let right = other.type_of();
        let object = |kind: &str| matches!(kind, "object" | "function");
        if left == right || (object(left) && object(right)) {
            return Ok(self.strict_equals(other));
        }
        if object(left) {
            return Self::Text(self.to_text()?).loose_equals(other);
        }
        if object(right) {
            return self.loose_equals(&Self::Text(other.to_text()?));
        }
        if left == "symbol" || right == "symbol" {
            return Ok(false);
        }
        if left == "bigint" || right == "bigint" {
            // Bigints enter this lane as caught primitive reasons. Comparing
            // via a double would round integers above the safe integer range.
            let (big, small) = if left == "bigint" { (self, other) } else { (other, self) };
            let Self::Reason(reason) = big else { unreachable!() };
            let n = self::__tsr_bigint::from_text(&reason.message);
            return Ok(match small {
                Self::Text(text) => self::__tsr_bigint::parse_text(text).as_ref() == Some(&n),
                _ => self::__tsr_bigint::cmp_number(&n, small.to_number()?) == Some(::core::cmp::Ordering::Equal),
            });
        }
        // The remaining pairs are unlike types drawn from boolean, number
        // and string. Each comparison converts both sides to numbers.
        Ok(self.to_number()? == other.to_number()?)
    }
}
