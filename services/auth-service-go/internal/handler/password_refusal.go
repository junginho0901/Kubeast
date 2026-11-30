package handler

import (
	"errors"
	"net/http"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/security"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// passwordRuleOf is the rule security.ValidatePassword refused a password by, empty for any other error.
func passwordRuleOf(err error) model.PasswordRule {
	var refusal *security.PasswordRefusal
	if !errors.As(err, &refusal) {
		return model.PasswordRule{}
	}
	return model.PasswordRule{Code: refusal.Code, Values: refusal.Values}
}

// refusePassword answers 400 for a password the rules refused at sign-up or one's own change: the English sentence as
// detail, and the rule beside it, which the screen words in the reader's language.
func refusePassword(w http.ResponseWriter, err error) {
	response.JSON(w, http.StatusBadRequest, model.PasswordRefusal{Detail: err.Error(), PasswordRule: passwordRuleOf(err)})
}
