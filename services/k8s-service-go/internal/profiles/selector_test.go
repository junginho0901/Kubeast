package profiles

// selector is the label selector of a read: the scope first, then the caller's matches, in a fixed order.
func (s *Store) selector(value string, sc Scope, f Filter) (string, error) {
	return s.selectorOf(reader{value: value}, sc, f)
}

// selectorOf is selector for the reads of rd.
func (s *Store) selectorOf(rd reader, sc Scope, f Filter) (string, error) {
	ms, err := s.matchersOf(rd, sc, f)
	if err != nil {
		return "", err
	}
	return selectorText(ms), nil
}
